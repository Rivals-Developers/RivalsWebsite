// Who acts on the scrim board, for the site and the Discord buttons alike.
import { error } from '@sveltejs/kit'
import { isRestrictedRole } from '$lib/server/auth/profile'
import { getActiveMemberships, isCaptainLike } from '$lib/server/teams/membership'
import { supabaseAdmin } from '$lib/supabase/admin'

/**
 * A league team its captain or manager speaks for, or a signed-in player's own pickup side
 * (preseason trial lineups, shown as "<name> Team"). `id` is the lifecycle's actor and the
 * value of `column` on the rows the side owns; `profileId` is the person acting.
 */
export type Side = { column: 'team_id' | 'profile_id'; id: string; profileId: string }

export type SideRow = { team_id: string | null; profile_id: string | null }
/** The id of the side that owns a row; the schema guarantees exactly one of the two is set. */
export const sideOf = (row: SideRow) => (row.team_id ?? row.profile_id)!

/** The side `profile` acts as, or null for a restricted or banned account. */
export async function sideForProfile(profile: {
  id: string
  role?: string | null
}): Promise<Side | null> {
  if (profile.role !== 'admin' && isRestrictedRole(profile.role)) return null
  const [memberships, { data: season, error: se }] = await Promise.all([
    getActiveMemberships(profile.id),
    supabaseAdmin.from('seasons').select('id').eq('is_active', true).maybeSingle(),
  ])
  if (se) throw error(500, 'Failed to load the season.')
  const teamIds = memberships.filter((m) => isCaptainLike(m.role)).map((m) => m.team_id)
  if (season && teamIds.length) {
    const { data: team, error: te } = await supabaseAdmin
      .from('teams')
      .select('id')
      .eq('season_id', season.id)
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
