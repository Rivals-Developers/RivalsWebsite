import { resolveSeasonStatBatchIds } from '#lib/server/stats/season-batches.ts'

/**
 * Which past seasons a season's ratings look back on: the two most recent
 * finished Rivals seasons before it that have stats. This rolls forward on its
 * own when the next season's signups open.
 */

/** How much each counts, most recent first: the latest season counts double. */
const WEIGHTS = [1, 0.5]

export type SeasonRow = {
  id: string
  code: string
  kind: string | null
  ends_on: string | null
  metadata: { stat_batches?: unknown } | null
}

export type StatBatchRow = {
  id: string
  season_id: string | null
  metadata: { source_match_ids?: unknown } | null
}

export type PerformanceSeason = { code: string; weight: number; batchIds: string[] }

const seasonNumber = (code: string) => {
  const n = /^rivals(\d+)$/i.exec(code.trim())?.[1]
  return n ? Number(n) : null
}

/**
 * The batches generated from a season's matches that add up to its totals.
 * They can overlap (one for the regular season, one for week 1), so the
 * biggest is taken first and any that repeats one of its matches is left out.
 */
export function wholeSeasonBatchIds(batches: StatBatchRow[]): string[] {
  const seen = new Set<string>()
  return batches
    .map(({ id, metadata }) => {
      const matches = metadata?.source_match_ids
      return { id, matches: Array.isArray(matches) ? matches.map(String) : [] }
    })
    .sort((a, b) => b.matches.length - a.matches.length || a.id.localeCompare(b.id))
    .filter(({ matches }) => {
      if (!matches.length || matches.some((m) => seen.has(m))) return false
      for (const m of matches) seen.add(m)
      return true
    })
    .map((b) => b.id)
}

/** Oldest first, as the performance model expects. `today` is YYYY-MM-DD. */
export function pickPerformanceSeasons(
  rated: { id: string; code: string } | null,
  seasons: SeasonRow[],
  generatedBatches: StatBatchRow[],
  today: string
): PerformanceSeason[] {
  const before = (rated && seasonNumber(rated.code)) ?? Infinity
  return seasons
    .flatMap((season) => {
      const number = seasonNumber(season.code)
      if (number === null || number >= before || season.id === rated?.id) return []
      if (season.kind === 'external' || (season.ends_on && season.ends_on >= today)) return []
      const curated = resolveSeasonStatBatchIds(season)
      const batchIds = curated.length
        ? curated
        : wholeSeasonBatchIds(generatedBatches.filter((b) => b.season_id === season.id))
      return batchIds.length ? [{ number, code: season.code, batchIds }] : []
    })
    .sort((a, b) => b.number - a.number)
    .slice(0, WEIGHTS.length)
    .map(({ code, batchIds }, i) => ({ code, batchIds, weight: WEIGHTS[i]! }))
    .reverse()
}
