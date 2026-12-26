// Who is available to sub, and the matches a team might need one for.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { leagueTeamsOf } from '#lib/server/scrims/sides.ts'
import { effectiveValue } from '#lib/server/signups/index.ts'
import { isCalculatorOpen, type SignupSeason } from '#lib/server/signups/season.ts'
import {
  bySkill,
  SUB_REQUEST_KIND,
  subRequestSubject,
  type Availability,
  type AvailableSub,
  type Role,
} from '#lib/subs.ts'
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
export async function loadAvailableSubs(
  now: Date
): Promise<{ subs: AvailableSub[]; ratingsReleased: boolean }> {
  const [{ data, error: e }, { data: season, error: se }] = await Promise.all([
    supabaseAdmin.from('sub_availability').select(COLUMNS).gt('available_until', now.toISOString()),
    supabaseAdmin
      .from('seasons')
      .select('id, code, name, calculator_opens_at')
      .eq('is_active', true)
      .maybeSingle(),
  ])
  if (e || se) throw error(500, 'Failed to load available subs.')
  const ratingsReleased = isCalculatorOpen(season as SignupSeason | null, now.getTime())
  const rows = (data ?? []) as Row[]
  if (!rows.length) return { subs: [], ratingsReleased }

  const ids = rows.map((row) => row.profile_id)
  const [directory, teamIds, { data: signups, error: ge }] = await Promise.all([
    loadPlayerDirectory(ids),
    leagueTeamsOf(ids),
    supabaseAdmin
      .from('player_signups')
      .select(
        'profile_id, season_id, current_rank, peak_rank, computed_value, manual_adjustment, manual_value_override'
      )
      .in('profile_id', ids)
      .eq('status', 'approved')
      .order('created_at', { ascending: false }),
  ])
  if (ge) throw error(500, 'Failed to load player ranks.')
  const teamNames = await loadTeamNames([...teamIds.values()])

  const subs = rows.flatMap((row): AvailableSub[] => {
    const player = directory.get(row.profile_id)
    if (!player || isRestrictedRole(player.role)) return []
    // This season's signup if there is one, else the latest.
    const own = (signups ?? []).filter((s) => s.profile_id === row.profile_id)
    const current = own.find((s) => s.season_id === season?.id)
    const signup = current ?? own[0]
    const teamId = teamIds.get(row.profile_id)
    return [
      {
        ...toAvailability(row),
        profileId: row.profile_id,
        name: player.display_name || player.riot_name || 'Player',
        riotId: player.riot_name
          ? [player.riot_name, player.riot_tag].filter(Boolean).join('#')
          : null,
        rank: signup?.current_rank ?? null,
        peakRank: signup?.peak_rank ?? null,
        oldRank: !!signup && !current,
        rating: ratingsReleased && current ? effectiveValue(current) : null,
        team: teamId ? { id: teamId, name: teamNames.get(teamId) ?? 'Unknown team' } : null,
        discord: player.discord_username,
        canMessage: !!player.discord_id,
      },
    ]
  })
  return { subs: subs.sort(bySkill), ratingsReleased }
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

export type SubMatch = { id: string; scheduledAt: string; opponentId: string; opponent: string }

/** The team's approved matches that have a time and have not started, soonest first. */
export async function loadUpcomingMatches(teamId: string, now: Date): Promise<SubMatch[]> {
  const { data, error: e } = await supabaseAdmin
    .from('matches')
    .select('id, scheduled_at, team_a_id, team_b_id')
    .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`)
    .eq('approval_status', 'approved')
    .eq('status', 'scheduled')
    .gt('scheduled_at', now.toISOString())
    .order('scheduled_at')
  if (e) throw error(500, 'Failed to load your matches.')
  const matches = (data ?? []).map((m) => ({
    id: m.id as string,
    scheduledAt: m.scheduled_at as string,
    opponentId: (m.team_a_id === teamId ? m.team_b_id : m.team_a_id) as string,
  }))
  const names = await loadTeamNames(matches.map((m) => m.opponentId).filter(Boolean))
  return matches.map((m) => ({ ...m, opponent: names.get(m.opponentId) ?? 'TBD' }))
}
