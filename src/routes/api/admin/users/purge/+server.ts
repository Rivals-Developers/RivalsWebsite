import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { errorMessage } from '#lib/server/errors.ts'

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const POST: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => ({}))
  const userId = normalizeOptional(body.userId)

  if (!userId) throw error(400, 'userId is required')
  if (userId === admin.id) throw error(400, 'You cannot purge yourself')

  const { data: target, error: targetError } = await supabaseAdmin
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .single()

  if (targetError || !target) throw error(404, 'Target user not found')
  if (target.role === 'admin') throw error(403, 'Cannot purge an admin user')

  // Remove user from participation lists.
  const { error: invitesError } = await supabaseAdmin
    .from('team_invites')
    .delete()
    .or(`invited_profile_id.eq.${userId},invited_by_profile_id.eq.${userId}`)
  if (invitesError) throw error(500, 'Failed to remove team invites')

  const { error: observerError } = await supabaseAdmin
    .from('observer_registration')
    .delete()
    .eq('profile_id', userId)
  if (observerError) throw error(500, 'Failed to remove observer registration')

  const now = new Date().toISOString()
  const { error: membershipsError } = await supabaseAdmin
    .from('team_memberships')
    .update({ is_active: false, left_at: now })
    .eq('profile_id', userId)
    .eq('is_active', true)
    .is('left_at', null)
  if (membershipsError) throw error(500, 'Failed to remove team memberships')

  // Best-effort cleanup.
  const { error: freeAgentError } = await supabaseAdmin
    .from('free_agent_listings')
    .delete()
    .eq('profile_id', userId)
  if (freeAgentError && !errorMessage(freeAgentError).includes('free_agent_listings')) {
    throw error(500, 'Failed to remove free agent listing')
  }

  const { error: subError } = await supabaseAdmin
    .from('sub_availability')
    .delete()
    .eq('profile_id', userId)
  // PGRST205: the table's migration hasn't run yet, so there is nothing to remove.
  if (subError && subError.code !== 'PGRST205')
    throw error(500, 'Failed to remove sub availability')

  await logAdminAction({
    adminProfileId: admin.id,
    actionType: 'user_purged_from_lists',
    targetTable: 'profiles',
    targetId: userId,
  })

  return json({ success: true })
}
