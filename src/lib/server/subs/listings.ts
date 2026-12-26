// Who is available to sub, and the matches a team might need one for.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { leagueTeamsOf } from '#lib/server/scrims/sides.ts'
import { loadPlayerFacts, type SeasonRules } from '#lib/server/subs/players.ts'
import {
  bySkill,
  SUB_REQUEST_KIND,
  subRequestSubject,
  type Availability,
  type AvailableSub,
  type Role,
} from '#lib/subs.ts'
import type { TeamMatch } from '#lib/subs-fit.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type Row = {
  profile_id: string
  days: number[]
  roles: Role[]
  earliest_start: number | null
  latest_start: number | null
  available_until: string
}
const COLUMNS = 'profile_id, days, roles, earliest_start, latest_start, available_until'

const toAvailability = (row: Row): Availability => ({
  days: row.days,
  roles: row.roles,
  earliestStart: row.earliest_start,
  latestStart: row.latest_start,
  availableUntil: row.available_until,
})

/** The player's own entry, or null when they are not available (or it ran out). */
export async function loadAvailability(profileId: string, now: Date): Promise<Availability | null> {
  const { data, error: e } = await supabaseAdmin
    .from('sub_availability')
    .select(COLUMNS)
    .eq('profile_id', profileId)
    .gt('available_until', now.toISOString())
    .maybeSingle()
  if (e) throw error(500, 'Failed to load your availability.')
  return data ? toAvailability(data as Row) : null
}

/**
 * Everyone available right now, for captains and admins only: it carries
 * Discord names. Ratings are included once the active season's are released.
 */
export async function loadAvailableSubs(now: Date, rules: SeasonRules): Promise<AvailableSub[]> {
  const { data, error: e } = await supabaseAdmin
    .from('sub_availability')
    .select(COLUMNS)
    .gt('available_until', now.toISOString())
  if (e) throw error(500, 'Failed to load available subs.')
  const rows = (data ?? []) as Row[]
  if (!rows.length) return []

  const ids = rows.map((row) => row.profile_id)
  const [players, teamIds] = await Promise.all([
    loadPlayerFacts(ids, rules, { withStats: true }),
    leagueTeamsOf(ids),
  ])
  const [teamNames, teamMatches] = await Promise.all([
    loadTeamNames([...teamIds.values()]),
    loadTeamMatches([...teamIds.values()], now),
  ])

  const subs = rows.flatMap((row): AvailableSub[] => {
    const player = players.get(row.profile_id)
    if (!player || isRestrictedRole(player.login.role)) return []
    const { login, ...facts } = player
    const teamId = teamIds.get(row.profile_id)
    return [
      {
        ...toAvailability(row),
        ...facts,
        profileId: row.profile_id,
        team: teamId ? { id: teamId, name: teamNames.get(teamId) ?? 'Unknown team' } : null,
        teamMatches: teamMatches.get(teamId ?? '') ?? [],
        discord: login.discord_username,
        canMessage: !!login.discord_id,
      },
    ]
  })
  return subs.sort(bySkill)
}

/** Longest a match can run (a best of 5), so one that has started still counts. */
const LONGEST_MATCH_MS = 5 * 60 * 60_000

/** Each team's league matches that are still to be played or may still be going. */
export async function loadTeamMatches(
  teamIds: string[],
  now: Date
): Promise<Map<string, TeamMatch[]>> {
  const teams = new Map<string, TeamMatch[]>(teamIds.map((id) => [id, []]))
  if (!teams.size) return teams
  const { data, error: e } = await supabaseAdmin
    .from('matches')
    .select('scheduled_at, best_of, team_a_id, team_b_id')
    .eq('approval_status', 'approved')
    .in('status', ['scheduled', 'live'])
    .gt('scheduled_at', new Date(now.getTime() - LONGEST_MATCH_MS).toISOString())
    .order('scheduled_at')
  if (e) throw error(500, 'Failed to load league matches.')
  const sides = (data ?? []).flatMap((m) => [
    { match: m, teamId: m.team_a_id, opponentId: m.team_b_id },
    { match: m, teamId: m.team_b_id, opponentId: m.team_a_id },
  ])
  const own = sides.filter((side) => teams.has(side.teamId))
  const names = await loadTeamNames(own.map((side) => side.opponentId).filter(Boolean))
  for (const { match, teamId, opponentId } of own)
    teams.get(teamId)!.push({
      scheduledAt: match.scheduled_at,
      bestOf: match.best_of,
      opponent: names.get(opponentId) ?? 'another team',
    })
  return teams
}

async function loadTeamNames(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const { data, error: e } = await supabaseAdmin
    .from('teams')
    .select('id, name')
    .in('id', [...new Set(ids)])
  if (e) throw error(500, 'Failed to load teams.')
  return new Map((data ?? []).map((team) => [team.id, team.name]))
}

/** Players the team has already had the bot DM about these matches, as `matchId:profileId`. */
export async function loadAsked(teamId: string, matchIds: string[]): Promise<string[]> {
  if (!matchIds.length) return []
  const { data, error: e } = await supabaseAdmin
    .from('discord_posts')
    .select('subject_id')
    .eq('kind', SUB_REQUEST_KIND)
    // A row without a message is a send still in progress, or one that failed.
    .not('message_id', 'is', null)
    .or(matchIds.map((id) => `subject_id.like."${subRequestSubject(id, teamId, '%')}"`).join(','))
  if (e) throw error(500, 'Failed to load who you have asked.')
  return (data ?? []).map((row) => {
    const [matchId, , profileId] = (row.subject_id as string).split(':')
    return `${matchId}:${profileId}`
  })
}

export type SubMatch = TeamMatch & { id: string; opponentId: string; opponentLogo?: string | null }

/** The team's approved matches that have a time and have not started, soonest first. */
export async function loadUpcomingMatches(teamId: string, now: Date): Promise<SubMatch[]> {
  const { data, error: e } = await supabaseAdmin
    .from('matches')
    .select('id, scheduled_at, best_of, team_a_id, team_b_id')
    .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`)
    .eq('approval_status', 'approved')
    .eq('status', 'scheduled')
    .gt('scheduled_at', now.toISOString())
    .order('scheduled_at')
  if (e) throw error(500, 'Failed to load your matches.')
  const matches = (data ?? []).map((m) => ({
    id: m.id as string,
    scheduledAt: m.scheduled_at as string,
    bestOf: m.best_of as number,
    opponentId: (m.team_a_id === teamId ? m.team_b_id : m.team_a_id) as string,
  }))
  const teams = await loadTeamsById(matches.map((m) => m.opponentId))
  return matches.map((m) => ({
    ...m,
    opponent: teams.get(m.opponentId)?.name ?? 'TBD',
    opponentLogo: teams.get(m.opponentId)?.logo_url,
  }))
}
