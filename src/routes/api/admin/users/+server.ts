import { json, error } from '@sveltejs/kit'
import type { RequestHandler } from './$types'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { normalizeRiotBaseNullable, isValidRiotBaseLenient } from '#lib/server/riot-id.ts'
import { listAdminUsers } from '#lib/server/admin/users.ts'
import { claimRelinkAfterProfileUpdate } from '#lib/server/players/claim-relink.ts'
import { rematchPlayerMatchMapStatsForBase } from '#lib/server/imports/matching.ts'
import { invalidateProfileRole } from '#lib/server/cache.ts'
import { loadRiotLinks, syncPrimaryRiotName } from '#lib/server/players/riot-accounts.ts'
import { lookupPlayer } from '#lib/server/players/directory.ts'
import { RiotIdentityError, setIdentityDisplayName } from '#lib/server/players/riot-identities.ts'
import { IDENTITY_USER_PREFIX } from '#lib/admin/types.ts'

// GET all users
export const GET: RequestHandler = async ({ locals }) => {
  await requireAdmin(locals.user)
  return json({ users: await listAdminUsers() })
}

// PATCH update user role
export const PATCH: RequestHandler = async ({ locals, request }) => {
  const profile = await requireAdmin(locals.user)

  const body = await request.json()
  const { userId, newRole } = body
  const riotIdBase = normalizeRiotBaseNullable(body.riotIdBase)

  if (!userId) {
    throw error(400, 'User ID is required')
  }

  if (newRole) {
    const validRoles = ['user', 'writer', 'admin', 'restricted', 'banned']
    if (!validRoles.includes(newRole)) {
      throw error(400, 'Invalid role')
    }
  }

  if (!isValidRiotBaseLenient(riotIdBase)) throw error(400, 'Invalid Riot ID base')

  // Blank resets to the Riot name; otherwise the same 2–40 rule as the player page.
  const hasDisplayName = 'displayName' in body
  const displayName = String(body.displayName ?? '')
    .trim()
    .slice(0, 40)
  if (hasDisplayName && displayName.length === 1) {
    throw error(400, 'Display names need at least 2 characters')
  }

  // A player who has never logged in: only their identity's name can be set.
  if (typeof userId === 'string' && userId.startsWith(IDENTITY_USER_PREFIX)) {
    if (!hasDisplayName || newRole || 'riotIdBase' in body) {
      throw error(400, 'Only the display name can be changed before a player logs in')
    }
    try {
      await setIdentityDisplayName(userId.slice(IDENTITY_USER_PREFIX.length), displayName || null)
    } catch (err) {
      if (err instanceof RiotIdentityError) throw error(err.status, err.message)
      throw err
    }
    return json({ success: true, message: 'User updated successfully' })
  }

  // Prevent admin from changing their own role (safety measure)
  if (newRole && userId === profile.id) {
    throw error(400, 'You cannot change your own role')
  }

  // Check the target user's current role
  const { data: targetUser, error: targetError } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .single()

  if (targetError || !targetUser) {
    throw error(404, 'Target user not found')
  }

  // Prevent removing admin access from other admins (can only be done in database)
  if (newRole && targetUser.role === 'admin' && newRole !== 'admin') {
    throw error(403, 'Cannot remove admin access. This can only be done directly in the database.')
  }

  // `riotIdBase` renames the player's primary Riot account.
  if (riotIdBase) {
    const { data: owner } = await supabaseAdmin
      .from('riot_accounts')
      .select('profile_id')
      .ilike('riot_name', riotIdBase)
      .not('profile_id', 'is', null)
      .neq('profile_id', userId)
      .limit(1)
    if (owner?.length) {
      throw error(409, 'That Riot ID is already claimed by another account')
    }
    await syncPrimaryRiotName(userId, riotIdBase)
  }

  const updatePayload: Record<string, unknown> = {}
  if (newRole) updatePayload.role = newRole
  if (hasDisplayName) {
    if (displayName) {
      // Custom, so signup / Riot ID flows never overwrite it.
      updatePayload.display_name = displayName
      updatePayload.display_name_is_custom = true
    } else {
      const link = (await loadRiotLinks([userId])).get(userId)
      const riotName =
        link?.riotId.split('#')[0] || (await lookupPlayer({ profileId: userId }))?.riot_name || null
      updatePayload.display_name = riotName
      updatePayload.display_name_is_custom = false
    }
  }

  if (Object.keys(updatePayload).length === 0 && !riotIdBase) {
    throw error(400, 'No user updates provided')
  }

  const { error: updateError } = Object.keys(updatePayload).length
    ? await supabaseAdmin.from('profiles').update(updatePayload).eq('id', userId)
    : { error: null }

  if (updateError) {
    console.error('Error updating user role:', updateError)
    throw error(500, 'Failed to update user role')
  }

  // hooks.server.ts caches the role by auth0_sub — drop it so the change
  // takes effect on the user's next request rather than after the TTL.
  if (newRole) {
    const { data: updatedProfile } = await supabaseAdmin
      .from('profiles')
      .select('auth0_sub')
      .eq('id', userId)
      .maybeSingle()
    invalidateProfileRole(updatedProfile?.auth0_sub)
  }

  if ('riotIdBase' in body && riotIdBase) {
    try {
      await claimRelinkAfterProfileUpdate(userId)
    } catch (err) {
      console.warn('claimRelinkAfterProfileUpdate failed after admin Riot name save:', err)
    }
    try {
      await rematchPlayerMatchMapStatsForBase(userId, riotIdBase)
    } catch (err) {
      console.warn('rematchPlayerMatchMapStatsForBase failed after admin Riot name save:', err)
    }
  }

  return json({
    success: true,
    message: newRole ? `User role updated to ${newRole}` : 'User updated successfully',
  })
}
