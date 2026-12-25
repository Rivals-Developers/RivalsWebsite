import { error, json, type RequestHandler } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { safeInt } from '#lib/server/parse.ts'
import {
  extractNumericLabel,
  isLatestLabel,
  normalizeRivalsGroupStatBatchFromDb,
  runRivalsBatchQuery,
  type NormalizedRivalsGroupStatBatch,
  type StatImportBatchRow,
} from '#lib/server/stats/rivals-batch.ts'
import { isWeekBatch } from '#lib/stats/sections.ts'
import {
  parseFullSeasonBatchId,
  resolveSeasonStatBatchIds,
} from '#lib/server/stats/season-batches.ts'
import { aggregateFullSeasonRows } from '#lib/server/stats/aggregate-full-season.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'

const STATS_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300'

/** Columns read from `rivals_group_stats`, shared by direct and aggregated reads. */
const STATS_ROW_SELECT =
  'id, player_name, profile_id, agents, games, games_won, games_lost, rounds, rounds_won, rounds_lost, acs, kd, kast_pct, adr, kills, deaths, assists, fk, fd, hs_pct, econ_rating, kpg, kpr, dpg, dpr, apg, apr, fkpg, fdpg, plants, plants_per_game, defuses, defuses_per_game, league_rank, mk_2k, mk_3k, mk_4k, mk_5k, mk_6k, mk_7k, clutches_won, clutches_attempted, import_batch_id, imported_at'

/** The `rivals_group_stats` column a sort key maps to; anything else falls to ACS. */
function sortColumn(sort: string): 'acs' | 'kd' | 'kast_pct' | 'adr' {
  if (sort === 'kd') return 'kd'
  if (sort === 'kast') return 'kast_pct'
  if (sort === 'adr') return 'adr'
  return 'acs'
}

export const GET: RequestHandler = async ({ url, setHeaders }) => {
  const batchId = url.searchParams.get('batchId')
  const onlyMatched = url.searchParams.get('onlyMatched') === 'true'
  const limit = Math.min(500, Math.max(1, safeInt(url.searchParams.get('limit'), 100)))
  const sort = (url.searchParams.get('sort') ?? 'acs').toLowerCase()

  // A `season:<code>` id is a whole-season aggregate. Nothing is stored under
  // that id; resolve it to the season's phase batches and sum them here.
  const seasonCode = parseFullSeasonBatchId(batchId)
  if (seasonCode) {
    type FullSeasonCache = {
      batch: {
        id: string
        display_name: string
        source_filename: null
        import_kind: 'aggregate'
        week_label: null
        section: 'full'
      } | null
      seasonKind: 'rivals' | 'external'
      rows: Record<string, unknown>[]
    }

    const cached = (await publicDataCache.wrap(
      `api:stats:season:${seasonCode}:${onlyMatched ? 'matched' : 'all'}`,
      async (): Promise<FullSeasonCache> => {
        const { data: season } = await supabaseAdmin
          .from('seasons')
          .select('code, name, kind, metadata')
          .eq('code', seasonCode)
          .maybeSingle()

        const sourceIds = resolveSeasonStatBatchIds(season ?? { code: seasonCode })
        const seasonKind = season?.kind === 'external' ? 'external' : 'rivals'
        if (sourceIds.length === 0) {
          return { batch: null, seasonKind, rows: [] }
        }

        // Every phase batch's rows together can pass PostgREST's 1000-row cap.
        let sourceRows
        try {
          sourceRows = await fetchAllRowsByKey<Record<string, unknown> & { id: number }>(() => {
            let query = supabaseAdmin
              .from('rivals_group_stats')
              .select(STATS_ROW_SELECT)
              .in('import_batch_id', sourceIds)
            if (onlyMatched) query = query.not('profile_id', 'is', null)
            return query
          })
        } catch {
          throw error(500, 'Failed to load stats')
        }

        const seasonName = (season?.name as string | null) ?? null
        return {
          batch: {
            id: batchId!,
            display_name: seasonName ? `${seasonName} (Full)` : 'Full Season',
            source_filename: null,
            import_kind: 'aggregate',
            week_label: null,
            section: 'full',
          },
          seasonKind,
          rows: aggregateFullSeasonRows(sourceRows, batchId!),
        }
      },
      (value) => (value as FullSeasonCache).batch !== null
    )) as FullSeasonCache

    if (!cached.batch) {
      return json({ batchId, batch: null, seasonKind: cached.seasonKind, rows: [] })
    }

    const col = sortColumn(sort)
    const sorted = [...cached.rows].sort((a, b) => {
      const av = a[col] == null ? -Infinity : Number(a[col])
      const bv = b[col] == null ? -Infinity : Number(b[col])
      return bv - av
    })

    setHeaders({ 'cache-control': STATS_CACHE_CONTROL })
    return json({
      batchId,
      batch: cached.batch,
      seasonKind: cached.seasonKind,
      rows: sorted.slice(0, limit),
    })
  }

  let effectiveBatchId = batchId
  if (!effectiveBatchId) {
    // Default batch selection:
    // Prefer aggregate imports and sort by label (Season N) rather than upload time.
    const { data: batchRows, error: batchError } = await supabaseAdmin
      .from('stat_import_batches')
      .select('id, display_name, import_kind, week_label, created_at, metadata, sort_order')
      .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
      .order('created_at', { ascending: false })
      .limit(200)

    if (batchError) throw error(500, 'Failed to load stats')

    const normalized: NormalizedRivalsGroupStatBatch[] = (batchRows ?? []).map(
      (b: StatImportBatchRow) =>
        normalizeRivalsGroupStatBatchFromDb(b, { displayNameFallback: 'empty' })
    )

    const aggregates = normalized.filter((b) => b.import_kind === 'aggregate' && !isWeekBatch(b))

    const pickFrom = (arr: typeof normalized) => {
      if (arr.length === 0) return null
      const copy = [...arr]
      copy.sort((a, b) => {
        const ao = a.sort_order
        const bo = b.sort_order
        if (typeof ao === 'number' && typeof bo === 'number' && ao !== bo) return ao - bo
        if (typeof ao === 'number' && typeof bo !== 'number') return -1
        if (typeof ao !== 'number' && typeof bo === 'number') return 1

        const aName = a.display_name ?? ''
        const bName = b.display_name ?? ''

        const aLatest = isLatestLabel(aName)
        const bLatest = isLatestLabel(bName)
        if (aLatest !== bLatest) return aLatest ? -1 : 1

        const na = extractNumericLabel(aName)
        const nb = extractNumericLabel(bName)
        if (na !== null && nb !== null && na !== nb) return nb - na

        const ta = a.created_at ? new Date(a.created_at).getTime() : 0
        const tb = b.created_at ? new Date(b.created_at).getTime() : 0
        if (ta !== tb) return tb - ta

        return String(aName).localeCompare(String(bName))
      })
      return copy[0]
    }

    const pick = pickFrom(aggregates)
    effectiveBatchId = pick?.id ?? null
  }

  if (!effectiveBatchId) return json({ batchId: null, batch: null, rows: [] })

  let batch: NormalizedRivalsGroupStatBatch | null = null
  type BatchRow = StatImportBatchRow & {
    season_id?: string | null
    metadata?: StatImportBatchRow['metadata'] & { source_season_id?: string | null }
  }
  let query = supabaseAdmin
    .from('rivals_group_stats')
    .select(STATS_ROW_SELECT)
    .eq('import_batch_id', effectiveBatchId)

  if (onlyMatched) {
    query = query.not('profile_id', 'is', null)
  }

  // Sort by a few safe columns.
  query = query.order(sortColumn(sort), { ascending: false, nullsFirst: false }).limit(limit)

  // A query only goes out once awaited, so `then` starts this one beside the batch's.
  const rowsRequest = query.then((result) => result)
  const { data: batchRow, error: batchError } = await runRivalsBatchQuery<BatchRow>((select) =>
    supabaseAdmin
      .from('stat_import_batches')
      .select(`${select}, season_id`)
      .eq('id', effectiveBatchId)
      .returns<BatchRow>()
      .maybeSingle()
  )

  if (!batchError && batchRow) {
    batch = normalizeRivalsGroupStatBatchFromDb(batchRow as StatImportBatchRow, {
      displayNameFallback: 'source_filename',
    })
  }

  // Week batches are not shown on the site. Answer an old link (or a
  // remembered cookie) to one as unknown, so /stats falls back to the default.
  if (batch && isWeekBatch(batch)) {
    return json({ batchId: null, batch: null, rows: [] })
  }

  // Only batches generated from matches carry a season; CSV-era rivals batches
  // have a NULL season_id and are always treated as rivals.
  let seasonKind: 'rivals' | 'external' = 'rivals'
  const batchSeasonId =
    (batchRow?.metadata as { source_season_id?: string | null } | null)?.source_season_id ??
    (batchRow?.season_id as string | null | undefined) ??
    null
  if (batchSeasonId) {
    const { data: season } = await supabaseAdmin
      .from('seasons')
      .select('kind')
      .eq('id', batchSeasonId)
      .maybeSingle()
    if (season?.kind === 'external') seasonKind = 'external'
  }

  const { data: rows, error: rowsError } = await rowsRequest
  if (rowsError) throw error(500, 'Failed to load stats')

  if (batch) setHeaders({ 'cache-control': STATS_CACHE_CONTROL })
  return json({
    batchId: effectiveBatchId,
    batch,
    seasonKind,
    rows: rows ?? [],
  })
}
