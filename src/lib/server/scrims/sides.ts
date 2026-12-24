// Who acts on the scrim board, for the site and the Discord buttons alike.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { getActiveMemberships, isCaptainLike } from '#lib/server/teams/membership.ts'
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

/** The active season's id, or null between seasons. */
async function activeSeasonId(): Promise<string | null> {
  const { data, error: e } = await supabaseAdmin
    .from('seasons')
    .select('id')
    .eq('is_active', true)
    .maybeSingle()
  if (e) throw error(500, 'Failed to load the season.')
  return data?.id ?? null
}

/**
 * The league team each player is rostered on this season (any role), by profile id. A player
 * with no approved, active team this season is left out.
 */
export async function leagueTeamsOf(profileIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(profileIds)]
  if (!ids.length) return new Map()
  const [seasonId, { data: memberships, error: me }] = await Promise.all([
    activeSeasonId(),
    supabaseAdmin
      .from('team_memberships')
      .select('profile_id, team_id')
      .in('profile_id', ids)
      .eq('is_active', true)
      .is('left_at', null),
  ])
  if (me) throw error(500, 'Failed to load team rosters.')
  const rows = (memberships ?? []).filter(
    (m): m is { profile_id: string; team_id: string } => !!m.profile_id && !!m.team_id
  )
  if (!seasonId || !rows.length) return new Map()
  const { data: teams, error: te } = await supabaseAdmin
    .from('teams')
    .select('id')
    .eq('season_id', seasonId)
    .eq('approval_status', 'approved')
    .neq('status', 'disbanded')
    .in('id', [...new Set(rows.map((m) => m.team_id))])
  if (te) throw error(500, 'Failed to load teams.')
  const current = new Set((teams ?? []).map((t) => t.id))
  return new Map(rows.filter((m) => current.has(m.team_id)).map((m) => [m.profile_id, m.team_id]))
}

/** The league team `side` plays for this season, or null for a player on no team. */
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
  const [memberships, seasonId] = await Promise.all([
    getActiveMemberships(profile.id),
    activeSeasonId(),
  ])
  const teamIds = memberships.filter((m) => isCaptainLike(m.role)).map((m) => m.team_id)
  if (seasonId && teamIds.length) {
    const { data: team, error: te } = await supabaseAdmin
      .from('teams')
      .select('id')
      .eq('season_id', seasonId)
      .eq('approval_status', 'approved')
      .neq('status', 'disbanded')
      .in('id', teamIds)
      .limit(1)
      .maybeSingle()
    if (te) throw error(500, 'Failed to load your team.')
    if (team) return { column: 'team_id', id: team.id, profileId: profile.id }
  }
  return { column: 'profile_id', id: profile.id, profileId: profile.id }
}
