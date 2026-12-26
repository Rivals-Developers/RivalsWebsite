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
import { loadRoster, loadSeasonRules } from '#lib/server/subs/players.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { parseAvailability } from '#lib/subs.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import type { PageServerLoad } from './$types'

async function loadMatchesAndAsked(teamId: string, now: Date) {
  const matches = await loadUpcomingMatches(teamId, now)
  const asked = await loadAsked(
    teamId,
    matches.map((m) => m.id)
  )
  return { matches, asked }
}

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) return { viewer: 'signed-out' as const }
  const profile = await requireProfile(locals.user)
  const isAdmin = profile.role === 'admin'
  if (!isAdmin && isRestrictedRole(profile.role)) return { viewer: 'restricted' as const }

  const now = new Date()
  const [side, rules, mine, directory] = await Promise.all([
    sideForProfile(profile),
    loadSeasonRules(now),
    loadAvailability(profile.id, now),
    loadPlayerDirectory([profile.id]),
  ])
  const teamId = side?.column === 'team_id' ? side.id : null
  const [subs, roster, { matches, asked }, teams] = await Promise.all([
    // Discord names are in here, so only people who can use them get the list.
    teamId || isAdmin ? loadAvailableSubs(now, rules) : null,
    teamId ? loadRoster(teamId, rules, { withStats: true }) : [],
    teamId ? loadMatchesAndAsked(teamId, now) : { matches: [], asked: [] },
    loadTeamsById(teamId ? [teamId] : []),
  ])
  const me = directory.get(profile.id)
  return {
    viewer: 'player' as const,
    mine,
    hasDiscord: !!me?.discord_id,
    teamId,
    subs: subs && subs.filter((sub) => sub.profileId !== profile.id),
    /** Null until the season's ratings are released. */
    limits: subs && rules.limits,
    roster,
    matches,
    asked,
    /** Who the bot says is asking; null when the viewer can't ask, or a reply couldn't reach them. */
    sender:
      teamId && me?.discord_id
        ? {
            captain: me.display_name || 'A captain',
            team: teams.get(teamId)?.name ?? 'their team',
            discord: me.discord_username,
          }
        : null,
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
    const outId = String(form.get('out') ?? '')
    const playingIds = form.getAll('playing').map(String)
    const result = await askToSub(side, { profileId, matchId, outId, playingIds }, new Date())
    if (!result.ok) return fail(result.status, { error: result.error, askedId: profileId })
    return { asked: profileId, matchId }
  },
} satisfies Actions
