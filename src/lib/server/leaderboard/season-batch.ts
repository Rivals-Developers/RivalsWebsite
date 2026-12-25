import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { pickStandingsBatch } from '#lib/server/leaderboard/batch.ts'

export type StandingsBatchRow = {
  id: string
  display_name: string | null
  source_filename: string | null
  metadata: Record<string, unknown> | null
}

/**
 * A season's current standings batch: the table calculated from its matches,
 * falling back to the newest applied import (see `pickStandingsBatch`).
 *
 * Which season a batch belongs to is decided by the season of the teams in it,
 * not by `stat_import_batches.season_id` — that column is NULL on the Google
 * Sheets imports, which are the most recent standings there are. Recency alone
 * is worse: it showed Season 4's table on every event page, and kept a finished
 * season's table on the leaderboard as if it were current.
 *
 * Every import adds a full set of entries, so the season's entries are only
 * tested for (one per batch), never read out: that list would grow each week
 * and be cut off at the 1000-row cap.
 */
export async function loadSeasonStandingsBatch(
  seasonId: string
): Promise<StandingsBatchRow | null> {
  const { data, error } = await supabaseAdmin
    .from('stat_import_batches')
    .select(
      `id, display_name, source_filename, created_at, metadata,
       leaderboard_entries!inner (id, teams:teams!leaderboard_entries_team_id_fkey!inner (season_id))`
    )
    .eq('leaderboard_entries.teams.season_id', seasonId)
    .limit(1, { referencedTable: 'leaderboard_entries' })
    .filter('metadata->>import_type', 'eq', 'leaderboard_entries')
    .eq('status', 'applied')
    .order('created_at', { ascending: false })
  if (error) console.error('Failed to load the season standings batch:', error)

  const picked = pickStandingsBatch(data ?? [])
  if (!picked) return null
  const { id, display_name, source_filename, metadata } = picked
  return { id, display_name, source_filename, metadata }
}
