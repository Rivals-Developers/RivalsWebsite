import { syncSeasonAccoladesSafely } from '#lib/server/accolades/season-sync.ts'
import { runInBackground } from '#lib/server/background.ts'
import { clearPageCaches } from '#lib/server/cache.ts'
import { rebuildStatRecords } from '#lib/server/records/rebuild.ts'
import { refreshAllTimeBatches } from '#lib/server/stats/all-time.ts'
import { refreshLiveBatchesForMatches } from '#lib/server/stats/from-matches.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/*
 * The league-wide work behind a match edit: live stat batches, All Time, the
 * Hall of Fame stat records and season accolades. It reads whole seasons, so it
 * runs after the response instead of holding up the admin's save.
 *
 * Two rebuilds must not overlap: the one that read the older data could save
 * last. Edits on one server instance share a single worker. Across instances,
 * each edit moves a marker in `job_runs`; a rebuild that finds it moved by the
 * time it finishes runs again.
 */

export type MatchRebuild = {
  matchId: string
  adminProfileId: string
  /** Seasons whose accolades may change; empty when results did not. */
  seasonIds: string[]
}

const MARKER = 'match-rebuild'
/** Passes repeated only because another instance keeps editing. */
const MAX_REPEATS = 5

let waiting: MatchRebuild[] = []
let worker: Promise<void> | null = null

async function moveMarker(): Promise<void> {
  const { error } = await supabaseAdmin
    .from('job_runs')
    .upsert({ name: MARKER, last_run_at: new Date().toISOString() })
  if (error) console.error('Failed to mark a match rebuild:', error)
}

async function readMarker(): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('job_runs')
    .select('last_run_at')
    .eq('name', MARKER)
    .maybeSingle()
  if (error) console.error('Failed to read the match rebuild marker:', error)
  return data?.last_run_at ?? null
}

/** Best-effort: each piece has a manual fallback in admin, so one failing never stops the rest. */
async function rebuild(jobs: MatchRebuild[]): Promise<void> {
  const { adminProfileId } = jobs[jobs.length - 1]
  await refreshLiveBatchesForMatches({
    matchIds: [...new Set(jobs.map((job) => job.matchId))],
    adminProfileId,
  })
  // All Time and the records span every season, so any match can move them.
  await refreshAllTimeBatches({ adminProfileId }).catch((err) => {
    console.error('Failed to refresh all-time stat batches:', err)
  })
  await rebuildStatRecords().catch((err) => {
    console.error('Failed to rebuild stat records:', err)
  })
  const seasonIds = [...new Set(jobs.flatMap((job) => job.seasonIds))]
  if (seasonIds.length > 0) await syncSeasonAccoladesSafely({ seasonIds })
}

async function work(): Promise<void> {
  try {
    let jobs: MatchRebuild[] = []
    let repeats = 0
    for (;;) {
      if (waiting.length > 0) {
        jobs = [...jobs, ...waiting]
        waiting = []
        repeats = 0
      }
      const marker = await readMarker()
      await rebuild(jobs)
      // Pages cached while this ran still hold the old numbers.
      clearPageCaches()
      const moved = (await readMarker()) !== marker
      if (waiting.length > 0) continue
      if (!moved) return
      if (++repeats > MAX_REPEATS) {
        console.error('Match rebuild gave up waiting for other edits to settle')
        return
      }
    }
  } finally {
    // In the same tick as the last look at `waiting`, so no edit is missed.
    worker = null
  }
}

/** Rebuild everything league-wide that this match feeds, after the response. */
export async function queueMatchRebuild(job: MatchRebuild): Promise<void> {
  // Marked before it can run, so a rebuild under way elsewhere sees the edit.
  await moveMarker()
  waiting.push(job)
  // Every request waits on the shared worker, so its instance stays up until the work is done.
  runInBackground('Match rebuild', () => (worker ??= work()))
}
