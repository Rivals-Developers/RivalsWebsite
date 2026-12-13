import { supabaseAdmin } from '$lib/supabase/admin'
import { fetchAllRows } from '$lib/server/supabase/fetch-all'
import { loadPlayerDirectory } from '$lib/server/players/directory'
import { resolveSeasonStatBatchIds } from '$lib/server/stats/season-batches'
import { aggregateFullSeasonRows } from '$lib/server/stats/aggregate-full-season'
import { buildPerformanceScale, rankScore, type PerformanceScale } from '$lib/signups/formula'
import {
  buildPerformanceModel,
  performanceFor,
  type PerformanceModel,
  type PerformanceResult,
  type SeasonInput,
  type SeasonStatRow,
} from './performance-model'

/**
 * League performance for signup scores, from the site's own stats: see
 * `./performance-model` for the method.
 */

/**
 * The seasons performance is built from, oldest first, and how much each counts.
 * Season 4 is the most recent, so it counts double. Add each finished season
 * here (and drop the oldest) when a new one's signups open.
 */
export const PERFORMANCE_SEASONS = [
  { code: 'rivals3', weight: 0.5 },
  { code: 'rivals4', weight: 1 },
] as const

/** Past seasons' stats do not change, so the model is rebuilt at most this often. */
const CACHE_MS = 10 * 60_000

let cache: { at: number; model: Promise<PerformanceModel> } | null = null

/** Drop the cached model, after past stat rows are linked to a different player. */
export function clearPerformanceCache(): void {
  cache = null
}

/** The model, built once and reused until the cache runs out. */
function loadPerformanceModel(): Promise<PerformanceModel> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.model
  const model = buildFromDatabase()
  cache = { at: Date.now(), model }
  // A failed build must not stay cached.
  model.catch(() => {
    if (cache?.model === model) cache = null
  })
  return model
}

async function buildFromDatabase(): Promise<PerformanceModel> {
  const { data: seasonRows, error } = await supabaseAdmin
    .from('seasons')
    .select('id, code, metadata')
    .in(
      'code',
      PERFORMANCE_SEASONS.map((s) => s.code)
    )
  if (error) throw new Error(`Failed to load seasons: ${error.message}`)
  const seasonByCode = new Map((seasonRows ?? []).map((s) => [s.code as string, s]))

  const [inputs, fallbackRanks] = await Promise.all([
    Promise.all(
      PERFORMANCE_SEASONS.map(async ({ code, weight }): Promise<SeasonInput> => {
        const season = seasonByCode.get(code) ?? null
        const batchIds = resolveSeasonStatBatchIds(season ?? { code })
        const rows = await loadSeasonRows(batchIds, code)
        return { code, weight, rows }
      })
    ),
    loadSignupRanks(),
  ])

  return buildPerformanceModel(inputs, fallbackRanks)
}

async function loadSeasonRows(batchIds: string[], code: string): Promise<SeasonStatRow[]> {
  if (batchIds.length === 0) return []
  const rows = await fetchAllRows<Record<string, unknown>>(() =>
    supabaseAdmin.from('rivals_group_stats').select('*').in('import_batch_id', batchIds).order('id')
  )
  return aggregateFullSeasonRows(rows, `season:${code}`) as unknown as SeasonStatRow[]
}

/** Each player's latest signup rank, the last resort for a season with no rank on record. */
async function loadSignupRanks(): Promise<Map<string, string | null>> {
  const rows = await fetchAllRows<{ profile_id: string; current_rank: string | null }>(() =>
    supabaseAdmin
      .from('player_signups')
      .select('profile_id, current_rank, created_at')
      .order('created_at', { ascending: true })
      .order('id')
  )
  const ranks = new Map<string, string | null>()
  for (const row of rows) if (row.current_rank) ranks.set(row.profile_id, row.current_rank)
  return ranks
}

/** Performance for the given players, keyed by profile id; players without league stats are absent. */
export async function loadPerformanceForPlayers(
  profileIds: string[]
): Promise<Map<string, PerformanceResult>> {
  const ids = [...new Set(profileIds.filter(Boolean))]
  const found = new Map<string, PerformanceResult>()
  if (ids.length === 0) return found

  const [model, directory] = await Promise.all([loadPerformanceModel(), loadPlayerDirectory(ids)])
  for (const profileId of ids) {
    const entry = directory.get(profileId)
    const result = performanceFor(model, {
      profileId,
      names: [entry?.riot_name, ...(entry?.riot_ids ?? [])],
    })
    if (result) found.set(profileId, result)
  }
  return found
}

export async function loadPerformanceFor(profileId: string): Promise<PerformanceResult | null> {
  return (await loadPerformanceForPlayers([profileId])).get(profileId) ?? null
}

/** Everything a season's signup scores need: each player's performance and the season's scale. */
export type ScoringContext = {
  performance: Map<string, PerformanceResult>
  scale: PerformanceScale | null
  /**
   * Ratings are locked (the calculator has opened): a signup that already has
   * a score keeps it, and its ranks, until an admin sets a value by hand. Only
   * signups without a score yet are scored, on the locked scale.
   */
  locked: boolean
}

/**
 * The scoring context for a season. The scale is built from every signup in
 * the season that isn't rejected and has both ranks, so one player's change
 * can move everyone a little: after saving ranks, rescore the whole season
 * (`./rescore`).
 *
 * Ratings lock when the season's team calculator opens (`calculator_opens_at`):
 * from then on the scale saved in `seasons.performance_scale` is used, saved
 * by the first call after that time. Later signups and rank fixes are scored
 * on the locked scale; a signup that already had a score keeps it (`locked`).
 */
export async function loadScoringContext(seasonId: string): Promise<ScoringContext> {
  const rows = await fetchAllRows<{
    profile_id: string
    current_rank: string | null
    peak_rank: string | null
  }>(() =>
    supabaseAdmin
      .from('player_signups')
      .select('profile_id, current_rank, peak_rank')
      .eq('season_id', seasonId)
      .neq('status', 'rejected')
      .order('id')
  )
  const performance = await loadPerformanceForPlayers(rows.map((r) => r.profile_id))
  const lock = await loadScaleLock(seasonId)
  if (lock?.scale) return { performance, scale: lock.scale, locked: true }
  const scale = buildPerformanceScale(
    rows.map((r) => ({
      rankScore: rankScore(r.current_rank, r.peak_rank),
      perf: performance.get(r.profile_id)?.perf ?? null,
    }))
  )
  if (lock && scale) await saveLockedScale(seasonId, scale)
  return { performance, scale, locked: lock !== null }
}

/**
 * Whether a season's ratings are locked, and the scale saved when they
 * locked. Null when they aren't locked yet, or the lock can't be read (say
 * before the column's migration): scores then stay live.
 */
async function loadScaleLock(
  seasonId: string,
  now = Date.now()
): Promise<{ scale: PerformanceScale | null } | null> {
  const { data, error } = await supabaseAdmin
    .from('seasons')
    .select('calculator_opens_at, performance_scale')
    .eq('id', seasonId)
    .maybeSingle()
  if (error || !data) return null
  return isRatingsLocked(data.calculator_opens_at, now)
    ? { scale: parseScale(data.performance_scale) }
    : null
}

/** Ratings lock once the calculator's scheduled open time has passed. */
export function isRatingsLocked(calculatorOpensAt: string | null | undefined, now = Date.now()) {
  if (!calculatorOpensAt) return false
  const opensAt = new Date(calculatorOpensAt).getTime()
  return Number.isFinite(opensAt) && opensAt <= now
}

function parseScale(value: unknown): PerformanceScale | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const nums = [v.topPerf, v.bottomPerf, v.bottomRankScore]
  const noStats = v.noStats as Record<string, unknown> | undefined
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  if (typeof noStats?.a !== 'number' || typeof noStats?.b !== 'number') return null
  return value as PerformanceScale
}

/** Save the scale a season locked with; an existing one is never overwritten. */
async function saveLockedScale(seasonId: string, scale: PerformanceScale) {
  const { error } = await supabaseAdmin
    .from('seasons')
    .update({ performance_scale: scale })
    .eq('id', seasonId)
    .is('performance_scale', null)
  if (error) console.error('Failed to lock the performance scale:', error)
}
