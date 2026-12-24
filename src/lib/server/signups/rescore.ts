import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { computeSignupValue } from './index'
import { loadScoringContext } from './performance'

export type RescoreChange = { profileId: string; before: number | null; after: number | null }

/**
 * Recompute every signup score in a season with the current formula and save
 * the ones that changed. Every score leans on the season's scale, which is
 * built from all of its signups, so a change to one player (linked stats, new
 * ranks) can move the others a little: the whole season is redone.
 *
 * Once ratings are locked only signups without a score are scored; every
 * other score stays as it was.
 */
export async function rescoreSeasonSignups(
  seasonId: string
): Promise<{ changes: RescoreChange[]; approvedChanged: boolean }> {
  const { data: signups, error } = await supabaseAdmin
    .from('player_signups')
    .select('id, profile_id, current_rank, peak_rank, computed_value, status')
    .eq('season_id', seasonId)
  if (error) throw new Error(`Failed to load signups: ${error.message}`)

  const rows = signups ?? []
  const { performance, scale, locked } = await loadScoringContext(seasonId)
  const changes: RescoreChange[] = []
  let approvedChanged = false

  for (const s of rows) {
    if (locked && s.computed_value != null) continue
    const after = computeSignupValue({
      current_rank: s.current_rank,
      peak_rank: s.peak_rank,
      performance: performance.get(s.profile_id) ?? null,
      scale,
    })
    const before = s.computed_value == null ? null : Number(s.computed_value)
    if (after === before) continue
    const { error: saveError } = await supabaseAdmin
      .from('player_signups')
      .update({ computed_value: after })
      .eq('id', s.id)
    if (saveError) throw new Error(`Failed to save a signup score: ${saveError.message}`)
    changes.push({ profileId: s.profile_id, before, after })
    if (s.status === 'approved') approvedChanged = true
  }

  return { changes, approvedChanged }
}
