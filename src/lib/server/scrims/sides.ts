// Who acts on the scrim board, for the site and the Discord buttons alike.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import {
  SEASON_OPEN_COLUMNS,
  seasonTakesTeamPosts,
  type SeasonOpenFields,
} from '#lib/server/discord/season-open.ts'
import { isCaptainLike } from '#lib/server/teams/membership.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/**
 * A league team its captain or manager speaks for, or a signed-in player's own pickup side
 * (preseason trial lineups, shown as "<name> Team"). `id` is the lifecycle's actor and the
 * value of `column` on the rows the side owns; `profileId` is the person acting.
 */
export type Side = { column: 'team_id' | 'profile_id'; id: string; profileId: string }

export type SideRow = { team_id: string | null; profile_id: string | null }
/** The id of the side that owns a row; the schema guarantees exactly one of the two is set. */
export const sideOf = (row: SideRow) => (row.team_id ?? row.profile_id)!

type TeamSeason = SeasonOpenFields & {
  id: string
  kind?: string | null
  ends_on?: string | null
}

/**
 * The seasons whose teams count as current, best first. Teams are made before their season is
 * marked active, so a league season that is still ahead counts too. A running league season comes
 * first, then the next one, then an active season that is over or belongs to another league.
 */
export function currentTeamSeasons(seasons: TeamSeason[], now = new Date()): string[] {
  const today = now.toISOString().slice(0, 10)
  const rank = (s: TeamSeason) => {
    const league = s.kind !== 'external'
    if (s.is_active) return league && !(s.ends_on && s.ends_on < today) ? 0 : 2
    const ahead = seasonTakesTeamPosts(s, now) || !!(s.ends_on && s.ends_on >= today)
    return league && ahead ? 1 : null
  }
  return seasons
    .flatMap((s) => {
      const r = rank(s)
      return r === null ? [] : [{ id: s.id, rank: r, starts: s.starts_on ?? '9999' }]
    })
    .sort((a, b) => a.rank - b.rank || a.starts.localeCompare(b.starts))
    .map((s) => s.id)
}

/**
 * Each player's current team, by profile id, and whether they speak for it. Memberships stay
 * active after a season ends, so the season decides between several; within one season a team
 * they captain or manage comes first. Players on no approved, active team are left out.
 */
async function currentTeamsOf(
  profileIds: string[]
): Promise<Map<string, { teamId: string; leads: boolean }>> {
  const ids = [...new Set(profileIds)]
  if (!ids.length) return new Map()
  const [{ data: seasons, error: se }, { data: memberships, error: me }] = await Promise.all([
    supabaseAdmin.from('seasons').select(`id, kind, ends_on, ${SEASON_OPEN_COLUMNS}`),
    supabaseAdmin
      .from('team_memberships')
      .select('profile_id, team_id, role')
      .in('profile_id', ids)
      .eq('is_active', true)
      .is('left_at', null),
  ])
  if (se) throw error(500, 'Failed to load the season.')
  if (me) throw error(500, 'Failed to load team rosters.')
  const seasonIds = currentTeamSeasons((seasons ?? []) as unknown as TeamSeason[])
  const rows = (memberships ?? []).filter(
    (m): m is { profile_id: string; team_id: string; role: string } => !!m.profile_id && !!m.team_id
  )
  if (!seasonIds.length || !rows.length) return new Map()
  const { data: teams, error: te } = await supabaseAdmin
    .from('teams')
    .select('id, season_id')
    .in('season_id', seasonIds)
    .eq('approval_status', 'approved')
    .neq('status', 'disbanded')
    .in('id', [...new Set(rows.map((m) => m.team_id))])
  if (te) throw error(500, 'Failed to load teams.')
  const order = new Map((teams ?? []).map((t) => [t.id, seasonIds.indexOf(t.season_id as string)]))
  const best = new Map<string, { teamId: string; leads: boolean; order: number }>()
  for (const m of rows) {
    const at = order.get(m.team_id)
    if (at === undefined) continue
    const leads = isCaptainLike(m.role)
    const had = best.get(m.profile_id)
    if (!had || at < had.order || (at === had.order && leads && !had.leads))
      best.set(m.profile_id, { teamId: m.team_id, leads, order: at })
  }
  return best
}

/**
 * The league team each player is rostered on (any role), by profile id, from the moment teams are
 * made. A player with no approved, active team is left out.
 */
export async function leagueTeamsOf(profileIds: string[]): Promise<Map<string, string>> {
  return new Map([...(await currentTeamsOf(profileIds))].map(([id, team]) => [id, team.teamId]))
}

/** The league team `side` plays for, or null for a player on no team. */
export async function leagueTeamOf(side: Side): Promise<string | null> {
  if (side.column === 'team_id') return side.id
  return (await leagueTeamsOf([side.id])).get(side.id) ?? null
}

/** The side `profile` acts as, or null for a restricted or banned account. */
export async function sideForProfile(profile: {
  id: string
  role?: string | null
}): Promise<Side | null> {
  if (profile.role !== 'admin' && isRestrictedRole(profile.role)) return null
  const team = (await currentTeamsOf([profile.id])).get(profile.id)
  return team?.leads
    ? { column: 'team_id', id: team.teamId, profileId: profile.id }
    : { column: 'profile_id', id: profile.id, profileId: profile.id }
}

/**
 * Who a row belongs to: its team, the league team its player is on now, or that player. So a
 * scrim posted by a player counts as their team's as soon as they have one.
 */
export const ownerOf = (row: SideRow, leagues: Map<string, string>) =>
  row.team_id ?? leagues.get(row.profile_id!) ?? row.profile_id!

/**
 * Whether `side` may act on a row: their own, or, for a captain or manager, any of their team's.
 * Other players on the team can only look.
 */
export const manages = (side: Side, row: SideRow, leagues: Map<string, string>) =>
  row.profile_id === side.profileId ||
  (side.column === 'team_id' && ownerOf(row, leagues) === side.id)

export const profileIdsOf = (rows: SideRow[]) => [
  ...new Set(rows.map((r) => r.profile_id).filter((id): id is string => !!id)),
]

/** Everyone whose rows count as `teamId`'s: the players on it now. */
export async function playersOf(teamId: string): Promise<string[]> {
  const { data, error: e } = await supabaseAdmin
    .from('team_memberships')
    .select('profile_id')
    .eq('team_id', teamId)
    .eq('is_active', true)
    .is('left_at', null)
  if (e) throw error(500, 'Failed to load team rosters.')
  const ids = (data ?? []).flatMap((m) => (m.profile_id ? [m.profile_id as string] : []))
  const leagues = await leagueTeamsOf(ids)
  return ids.filter((id) => leagues.get(id) === teamId)
}
