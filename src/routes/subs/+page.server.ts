import { error, fail, type Actions } from '@sveltejs/kit'
import { assertCanParticipate, isRestrictedRole, requireProfile } from '#lib/server/auth/profile.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { leagueTeamsOf, sideForProfile } from '#lib/server/scrims/sides.ts'
import { askToSign } from '#lib/server/subs/ask.ts'
import { loadAsked, loadAvailability, loadAvailableSubs } from '#lib/server/subs/listings.ts'
import { loadRoster, loadSeasonRules } from '#lib/server/subs/players.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { parseAvailability } from '#lib/subs.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) return { viewer: 'signed-out' as const }
  const profile = await requireProfile(locals.user)
  const isAdmin = profile.role === 'admin'
  if (!isAdmin && isRestrictedRole(profile.role)) return { viewer: 'restricted' as const }

  const now = new Date()
  const [side, rules, mine, directory, signed] = await Promise.all([
    sideForProfile(profile),
    loadSeasonRules(now),
    loadAvailability(profile.id, now),
    loadPlayerDirectory([profile.id]),
    leagueTeamsOf([profile.id]),
  ])
  const teamId = side?.column === 'team_id' ? side.id : null
  const signedTo = teamId ?? signed.get(profile.id) ?? null
  const [subs, roster, asked, teams] = await Promise.all([
    // Discord names are in here, so only people who can use them get the list.
    teamId || isAdmin ? loadAvailableSubs(now, rules) : null,
    teamId ? loadRoster(teamId, rules, { withStats: true }) : [],
    teamId ? loadAsked(teamId) : [],
    loadTeamsById([signedTo]),
  ])
  const me = directory.get(profile.id)
  return {
    viewer: 'player' as const,
    /** The viewer's team this season; only players without one can be listed. */
    signedTo: signedTo ? { id: signedTo, name: teams.get(signedTo)?.name ?? 'a team' } : null,
    mine,
    hasDiscord: !!me?.discord_id,
    teamId,
    subs: subs && subs.filter((sub) => sub.profileId !== profile.id),
    /** Null until the season's ratings are released. */
    limits: subs && rules.limits,
    roster,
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
    if ((await leagueTeamsOf([profile.id])).has(profile.id))
      return fail(409, { error: 'You’re already on a team this season, so you can’t be listed.' })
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
    if (e) throw error(500, 'Failed to save your listing.')
    return { saved: true }
  },

  remove: async ({ locals }) => {
    const profile = await requireProfile(locals.user)
    const { error: e } = await supabaseAdmin
      .from('sub_availability')
      .delete()
      .eq('profile_id', profile.id)
    if (e) throw error(500, 'Failed to remove your listing.')
    return { removed: true }
  },

  ask: async ({ request, locals }) => {
    const side = await sideForProfile(await requireProfile(locals.user))
    if (!side) throw error(403, 'Your account is restricted and cannot participate.')
    const profileId = String((await request.formData()).get('profile_id') ?? '')
    if (!profileId) return fail(400, { error: 'Pick a player first.' })
    await enforceRateLimit(`sub-ask:${side.profileId}`, {
      limit: 15,
      windowMs: 60 * 60_000,
      message: 'You have asked a lot of players. Try again later.',
    })
    const result = await askToSign(side, { profileId }, new Date())
    if (!result.ok) return fail(result.status, { error: result.error, askedId: profileId })
    return { asked: profileId }
  },
} satisfies Actions
