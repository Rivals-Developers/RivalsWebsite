import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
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

/** Columns read from `rivals_group_stats`, shared by direct and aggregated reads. */
const STATS_ROW_SELECT =
  'id, player_name, profile_id, agents, games, games_won, games_lost, rounds, rounds_won, rounds_lost, acs, kd, kast_pct, adr, kills, deaths, assists, fk, fd, hs_pct, econ_rating, kpg, kpr, dpg, dpr, apg, apr, fkpg, fdpg, plants, plants_per_game, defuses, defuses_per_game, league_rank, mk_2k, mk_3k, mk_4k, mk_5k, mk_6k, mk_7k, clutches_won, clutches_attempted, import_batch_id, imported_at'

export type LoadedStatsBatch = {
  batchId: string | null
  batch:
    | NormalizedRivalsGroupStatBatch
    | {
        id: string
        display_name: string
        source_filename: null
        import_kind: 'aggregate'
        week_label: null
        section: 'full'
      }
    | null
  seasonKind?: 'rivals' | 'external'
  rows: Record<string, unknown>[]
}

type CachedBatchPayload = {
  batch: LoadedStatsBatch['batch']
  seasonKind: 'rivals' | 'external'
  rows: Record<string, unknown>[]
}

/** The `rivals_group_stats` column a sort key maps to; anything else falls to ACS. */
function sortColumn(sort: string): 'acs' | 'kd' | 'kast_pct' | 'adr' {
  if (sort === 'kd') return 'kd'
  if (sort === 'kast') return 'kast_pct'
  if (sort === 'adr') return 'adr'
  return 'acs'
}

function sortAndSlice(
  rows: Record<string, unknown>[],
  sort: string,
  limit: number
): Record<string, unknown>[] {
  const col = sortColumn(sort)
  const sorted = [...rows].sort((a, b) => {
    const av = a[col] == null ? -Infinity : Number(a[col])
    const bv = b[col] == null ? -Infinity : Number(b[col])
    return bv - av
  })
  return sorted.slice(0, limit)
}

async function resolveDefaultBatchId(): Promise<string | null> {
  return publicDataCache.wrap(
    'api:stats:default-batch',
    async () => {
      // Default batch selection:
      // Prefer aggregate imports and sort by label (Season N) rather than upload time.
      const { data: batchRows, error: batchError } = await supabaseAdmin
        .from('stat_import_batches')
        .select('id, display_name, import_kind, week_label, created_at, metadata, sort_order')
        .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
        // A live batch made before its event is empty, so it can't be the default yet.
        .gt('row_count', 0)
        .order('created_at', { ascending: false })
        .limit(200)

      if (batchError) throw error(500, 'Failed to load stats')

      const normalized: NormalizedRivalsGroupStatBatch[] = (batchRows ?? []).map(
        (b: StatImportBatchRow) =>
          normalizeRivalsGroupStatBatchFromDb(b, { displayNameFallback: 'empty' })
      )

      const aggregates = normalized.filter((b) => b.import_kind === 'aggregate' && !isWeekBatch(b))
      if (aggregates.length === 0) return null

      const copy = [...aggregates]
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
      return copy[0]?.id ?? null
    },
    (id) => id !== null
  ) as Promise<string | null>
}

/**
 * Load a stats batch (a UUID batch, a synthetic `season:<code>` aggregate, or
 * the default batch) with short-lived in-process caching shared by `/api/stats`,
 * `/stats`, and `/compare`.
 */
export async function loadStatsBatch(options: {
  batchId?: string | null
  onlyMatched?: boolean
  limit?: number
  sort?: string
}): Promise<LoadedStatsBatch> {
  const batchId = options.batchId ?? null
  const onlyMatched = Boolean(options.onlyMatched)
  const limit = Math.min(500, Math.max(1, options.limit ?? 100))
  const sort = (options.sort ?? 'acs').toLowerCase()

  // A `season:<code>` id is a whole-season aggregate. Nothing is stored under
  // that id; resolve it to the season's phase batches and sum them here.
  const seasonCode = parseFullSeasonBatchId(batchId)
  if (seasonCode) {
    const cached = (await publicDataCache.wrap(
      `api:stats:season:${seasonCode}:${onlyMatched ? 'matched' : 'all'}`,
      async (): Promise<CachedBatchPayload> => {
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
      (value) => (value as CachedBatchPayload).batch !== null
    )) as CachedBatchPayload

    if (!cached.batch) {
      return { batchId, batch: null, seasonKind: cached.seasonKind, rows: [] }
    }

    return {
      batchId,
      batch: cached.batch,
      seasonKind: cached.seasonKind,
      rows: sortAndSlice(cached.rows, sort, limit),
    }
  }

  const effectiveBatchId = batchId ?? (await resolveDefaultBatchId())
  if (!effectiveBatchId) return { batchId: null, batch: null, rows: [] }

  const cached = (await publicDataCache.wrap(
    `api:stats:batch:${effectiveBatchId}:${onlyMatched ? 'matched' : 'all'}`,
    async (): Promise<CachedBatchPayload & { hidden?: boolean }> => {
      type BatchRow = StatImportBatchRow & {
        season_id?: string | null
        metadata?: StatImportBatchRow['metadata'] & { source_season_id?: string | null }
      }

      const rowsRequest = fetchAllRowsByKey<Record<string, unknown> & { id: number }>(() => {
        let query = supabaseAdmin
          .from('rivals_group_stats')
          .select(STATS_ROW_SELECT)
          .eq('import_batch_id', effectiveBatchId)
        if (onlyMatched) query = query.not('profile_id', 'is', null)
        return query
      })

      const { data: batchRow, error: batchError } = await runRivalsBatchQuery<BatchRow>((select) =>
        supabaseAdmin
          .from('stat_import_batches')
          .select(`${select}, season_id`)
          .eq('id', effectiveBatchId)
          .returns<BatchRow>()
          .maybeSingle()
      )

      const batch =
        !batchError && batchRow
          ? normalizeRivalsGroupStatBatchFromDb(batchRow as StatImportBatchRow, {
              displayNameFallback: 'source_filename',
            })
          : null

      // Week batches are not shown on the site. Answer an old link (or a
      // remembered cookie) to one as unknown, so /stats falls back to the default.
      if (batch && isWeekBatch(batch)) {
        // Avoid unhandled rejection if the parallel rows read fails.
        rowsRequest.catch(() => {})
        return { batch: null, seasonKind: 'rivals', rows: [], hidden: true }
      }

      // Only batches generated from matches carry a season; CSV-era rivals batches
      // have a NULL season_id and are always treated as rivals.
      let seasonKind: 'rivals' | 'external' = 'rivals'
      const batchSeasonId =
        (batchRow?.metadata as { source_season_id?: string | null } | null)?.source_season_id ??
        (batchRow?.season_id as string | null | undefined) ??
        null

      const [seasonRes, rows] = await Promise.all([
        batchSeasonId
          ? supabaseAdmin.from('seasons').select('kind').eq('id', batchSeasonId).maybeSingle()
          : Promise.resolve({ data: null }),
        rowsRequest.catch(() => {
          throw error(500, 'Failed to load stats')
        }),
      ])
      if (seasonRes.data?.kind === 'external') seasonKind = 'external'

      return { batch, seasonKind, rows }
    },
    (value) => (value as CachedBatchPayload).batch !== null
  )) as CachedBatchPayload & { hidden?: boolean }

  if (cached.hidden) return { batchId: null, batch: null, rows: [] }

  return {
    batchId: effectiveBatchId,
    batch: cached.batch,
    seasonKind: cached.seasonKind,
    rows: sortAndSlice(cached.rows, sort, limit),
  }
}
