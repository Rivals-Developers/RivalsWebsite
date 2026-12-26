import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { loadPlayerDirectory, type PlayerDirectoryEntry } from '#lib/server/players/directory.ts'
import { aggregateFullSeasonRows } from '#lib/server/stats/aggregate-full-season.ts'
import { buildPerformanceScale, rankScore, type PerformanceScale } from '#lib/signups/formula.ts'
import {
  buildPerformanceModel,
  performanceFor,
  type PerformanceModel,
  type PerformanceResult,
  type SeasonInput,
  type SeasonStatRow,
} from './performance-model'
import {
  pickPerformanceSeasons,
  type PerformanceSeason,
  type SeasonRow,
  type StatBatchRow,
} from './performance-seasons'
import { loadSignupSeason } from './season'

/**
 * League performance for signup scores, from the site's own stats: see
 * `./performance-model` for the method.
 */

/** Past seasons' stats do not change, so a model is rebuilt at most this often. */
const CACHE_MS = 10 * 60_000

/** One model per season being rated, as each looks back on different seasons. */
const cache = new Map<string, { at: number; model: Promise<PerformanceModel> }>()

/** Drop the cached models, after past stat rows are linked to a different player. */
export function clearPerformanceCache(): void {
  cache.clear()
}

/** The model for rating `seasonId` (the signup season by default), built once and reused. */
async function loadPerformanceModel(seasonId?: string): Promise<PerformanceModel> {
  const rated = seasonId ?? (await loadSignupSeason())?.id ?? ''
  const cached = cache.get(rated)
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.model
  const model = buildFromDatabase(rated)
  cache.set(rated, { at: Date.now(), model })
  // A failed build must not stay cached.
  model.catch(() => {
    if (cache.get(rated)?.model === model) cache.delete(rated)
  })
  return model
}

/** The past seasons `seasonId` is rated on, oldest first (see `./performance-seasons`). */
export async function loadPerformanceSeasons(
  seasonId: string | null
): Promise<PerformanceSeason[]> {
  const [seasons, batches] = await Promise.all([
    supabaseAdmin.from('seasons').select('id, code, kind, ends_on, metadata'),
    supabaseAdmin
      .from('stat_import_batches')
      .select('id, season_id, metadata')
      .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
      .filter('metadata->>generated_from_matches', 'eq', 'true')
      .eq('status', 'applied')
      .not('season_id', 'is', null)
      .gt('row_count', 0),
  ])
  if (seasons.error) throw new Error(`Failed to load seasons: ${seasons.error.message}`)
  if (batches.error) throw new Error(`Failed to load season stats: ${batches.error.message}`)
  const rows = (seasons.data ?? []) as SeasonRow[]
  return pickPerformanceSeasons(
    rows.find((s) => s.id === seasonId) ?? null,
    rows,
    (batches.data ?? []) as StatBatchRow[],
    new Date().toISOString().slice(0, 10)
  )
}

async function buildFromDatabase(ratedSeasonId: string): Promise<PerformanceModel> {
  const [inputs, fallbackRanks] = await Promise.all([
    loadPerformanceSeasons(ratedSeasonId).then((seasons) =>
      Promise.all(
        seasons.map(async ({ code, weight, batchIds }): Promise<SeasonInput> => ({
          code,
          weight,
          rows: await loadSeasonRows(batchIds, code),
        }))
      )
    ),
    loadSignupRanks(),
  ])

  return buildPerformanceModel(inputs, fallbackRanks)
}

const PERFORMANCE_STAT_COLUMNS =
  'id, profile_id, player_name, games, rounds, kills, deaths, fk, fd, acs, kast_pct, league_rank, imported_at'

async function loadSeasonRows(batchIds: string[], code: string): Promise<SeasonStatRow[]> {
  const rows = await fetchAllRowsByKey<Record<string, unknown> & { id: number }>(() =>
    supabaseAdmin
      .from('rivals_group_stats')
      .select(PERFORMANCE_STAT_COLUMNS)
      .in('import_batch_id', batchIds)
  )
  return aggregateFullSeasonRows(rows, `season:${code}`) as unknown as SeasonStatRow[]
}

/** Each player's latest signup rank, the last resort for a season with no rank on record. */
async function loadSignupRanks(): Promise<Map<string, string | null>> {
  const { data: rpcRows, error: rpcError } = await supabaseAdmin.rpc('latest_signup_ranks')
  if (!rpcError && Array.isArray(rpcRows)) {
    const ranks = new Map<string, string | null>()
    for (const row of rpcRows as Array<{ profile_id: string; current_rank: string | null }>) {
      if (row.current_rank) ranks.set(row.profile_id, row.current_rank)
    }
    return ranks
  }

  // Fallback if the RPC migration hasn't landed yet during a deploy window.
  const rows = await fetchAllRowsByKey<{
    id: string
    profile_id: string
    current_rank: string | null
    created_at: string
  }>(() =>
    supabaseAdmin
      .from('player_signups')
      .select('id, profile_id, current_rank, created_at')
      .not('current_rank', 'is', null)
  )
  // Pick the latest signup per profile by created_at (tie-breaking on id asc).
  const latest = new Map<string, { rank: string; createdAt: string; id: string }>()
  for (const row of rows) {
    if (!row.current_rank) continue
    const prev = latest.get(row.profile_id)
    if (
      !prev ||
      row.created_at > prev.createdAt ||
      (row.created_at === prev.createdAt && row.id > prev.id)
    ) {
      latest.set(row.profile_id, {
        rank: row.current_rank,
        createdAt: row.created_at,
        id: row.id,
      })
    }
  }
  const ranks = new Map<string, string | null>()
  for (const [profileId, entry] of latest) ranks.set(profileId, entry.rank)
  return ranks
}

/**
 * Performance for the given players, keyed by profile id; players without league stats are
 * absent. `seasonId` is the season being rated, the signup season by default.
 */
export async function loadPerformanceForPlayers(
  profileIds: string[],
  seasonId?: string,
  preloadedDirectory?: Map<string, PlayerDirectoryEntry>
): Promise<Map<string, PerformanceResult>> {
  const ids = [...new Set(profileIds.filter(Boolean))]
  const found = new Map<string, PerformanceResult>()
  if (ids.length === 0) return found

  const missingIds = preloadedDirectory ? ids.filter((id) => !preloadedDirectory.has(id)) : ids
  const [model, fetchedDirectory] = await Promise.all([
    loadPerformanceModel(seasonId),
    missingIds.length > 0 ? loadPlayerDirectory(missingIds) : Promise.resolve(new Map()),
  ])
  for (const profileId of ids) {
    const entry = preloadedDirectory?.get(profileId) ?? fetchedDirectory.get(profileId)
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
export async function loadScoringContext(
  seasonId: string,
  options?: { directory?: Map<string, PlayerDirectoryEntry> }
): Promise<ScoringContext> {
  const [rows, lock] = await Promise.all([
    fetchAllRowsByKey<{
      id: string
      profile_id: string
      current_rank: string | null
      peak_rank: string | null
    }>(() =>
      supabaseAdmin
        .from('player_signups')
        .select('id, profile_id, current_rank, peak_rank')
        .eq('season_id', seasonId)
        .neq('status', 'rejected')
    ),
    loadScaleLock(seasonId),
  ])
  const performance = await loadPerformanceForPlayers(
    rows.map((r) => r.profile_id),
    seasonId,
    options?.directory
  )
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
