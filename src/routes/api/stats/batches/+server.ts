import { json, type RequestHandler } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { safeInt } from '#lib/server/parse.ts'
import {
  normalizeRivalsGroupStatBatchFromDb,
  type NormalizedRivalsGroupStatBatch,
  type StatImportBatchRow,
} from '#lib/server/stats/rivals-batch.ts'

const BATCHES_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300'

export const GET: RequestHandler = async ({ url, setHeaders }) => {
  const limit = Math.min(200, Math.max(1, safeInt(url.searchParams.get('limit'), 50)))

  const normalized = (await publicDataCache.wrap(
    `api:stats:batches:${limit}`,
    async () => {
      const { data: batches, error: batchesError } = await supabaseAdmin
        .from('stat_import_batches')
        .select('id, source_filename, display_name, import_kind, week_label, created_at, metadata')
        .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
        .order('created_at', { ascending: false })
        .limit(limit)

      if (batchesError) {
        // Table may not exist yet in some environments.
        return null
      }

      return (batches ?? []).map((b: StatImportBatchRow) =>
        normalizeRivalsGroupStatBatchFromDb(b, {
          displayNameFallback: 'source_filename',
        })
      )
    },
    (value) => value !== null
  )) as NormalizedRivalsGroupStatBatch[] | null

  if (!normalized) {
    return json({ batches: [] })
  }

  setHeaders({ 'cache-control': BATCHES_CACHE_CONTROL })
  return json({ batches: normalized })
}
