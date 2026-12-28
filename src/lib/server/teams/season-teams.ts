import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'

export type SeasonTeam = { id: string; name: string; tag: string | null; disbanded: boolean }

/**
 * The teams the event page lists for a season, by name with disbanded ones
 * last, for switching between team pages. `teamId`, the team being viewed, is
 * always included: an admin can open one that isn't public yet.
 *
 * Never throws: a failed read only leaves the switcher out.
 */
export async function loadSeasonTeams(
  seasonId: string | null,
  teamId: string
): Promise<SeasonTeam[]> {
  if (!seasonId) return []
  const [{ data, error }, queued] = await Promise.all([
    supabaseAdmin
      .from('teams')
      .select('id, name, tag, status, approval_status')
      .eq('season_id', seasonId)
      .order('name', { ascending: true }),
    loadQueuedTeams(),
  ])
  if (error) {
    console.error("Error loading the season's teams:", error)
    return []
  }
  return (data ?? [])
    .filter((t) => t.id === teamId || (t.approval_status === 'approved' && !queued.has(t.id)))
    .map((t) => ({
      id: t.id,
      name: t.name,
      tag: t.tag ?? null,
      disbanded: t.status === 'disbanded',
    }))
    .toSorted((a, b) => Number(a.disbanded) - Number(b.disbanded))
}
