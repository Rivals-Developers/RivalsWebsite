import { error, fail, type Actions } from '@sveltejs/kit'
import { assertCanParticipate, isRestrictedRole, requireProfile } from '#lib/server/auth/profile.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { sideForProfile } from '#lib/server/scrims/sides.ts'
import { askToSub } from '#lib/server/subs/ask.ts'
import {
  loadAsked,
  loadAvailability,
  loadAvailableSubs,
  loadUpcomingMatches,
} from '#lib/server/subs/listings.ts'
import { parseAvailability } from '#lib/subs.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) return { viewer: 'signed-out' as const }
  const profile = await requireProfile(locals.user)
  const isAdmin = profile.role === 'admin'
  if (!isAdmin && isRestrictedRole(profile.role)) return { viewer: 'restricted' as const }

  const now = new Date()
  const [side, mine, directory] = await Promise.all([
    sideForProfile(profile),
    loadAvailability(profile.id, now),
    loadPlayerDirectory([profile.id]),
  ])
  const teamId = side?.column === 'team_id' ? side.id : null
  const [list, matches] = await Promise.all([
    // Discord names are in here, so only people who can use them get the list.
    teamId || isAdmin ? loadAvailableSubs(now) : null,
    teamId ? loadUpcomingMatches(teamId, now) : [],
  ])
  const asked = teamId
    ? await loadAsked(
        teamId,
        matches.map((m) => m.id)
      )
    : []
  return {
    viewer: 'player' as const,
    mine,
    hasDiscord: !!directory.get(profile.id)?.discord_id,
    isCaptain: !!teamId,
    list: list && { ...list, subs: list.subs.filter((sub) => sub.profileId !== profile.id) },
    matches,
    asked,
  }
}

export const actions = {
  save: async ({ request, locals }) => {
    const profile = await requireProfile(locals.user)
    assertCanParticipate(profile)
    const now = new Date()
    const parsed = parseAvailability(await request.formData(), now)
    if (!parsed.ok) return fail(400, { error: parsed.error })
    await enforceRateLimit(`sub-save:${profile.id}`, {
      limit: 20,
      windowMs: 10 * 60_000,
      message: 'Too many changes. Try again in a few minutes.',
    })
    const { error: e } = await supabaseAdmin
      .from('sub_availability')
      .upsert(
        { profile_id: profile.id, ...parsed.value, updated_at: now.toISOString() },
        { onConflict: 'profile_id' }
      )
    if (e) throw error(500, 'Failed to save your availability.')
    return { saved: true }
  },

  remove: async ({ locals }) => {
    const profile = await requireProfile(locals.user)
    const { error: e } = await supabaseAdmin
      .from('sub_availability')
      .delete()
      .eq('profile_id', profile.id)
    if (e) throw error(500, 'Failed to remove your availability.')
    return { removed: true }
  },

  ask: async ({ request, locals }) => {
    const side = await sideForProfile(await requireProfile(locals.user))
    if (!side) throw error(403, 'Your account is restricted and cannot participate.')
    const form = await request.formData()
    const profileId = String(form.get('profile_id') ?? '')
    const matchId = String(form.get('match_id') ?? '')
    if (!profileId || !matchId) return fail(400, { error: 'Pick a match first.' })
    await enforceRateLimit(`sub-ask:${side.profileId}`, {
      limit: 15,
      windowMs: 60 * 60_000,
      message: 'You have asked a lot of players. Try again later.',
    })
    const result = await askToSub(side, { profileId, matchId }, new Date())
    if (!result.ok) return fail(result.status, { error: result.error, askedId: profileId })
    return { asked: profileId, matchId }
  },
} satisfies Actions
