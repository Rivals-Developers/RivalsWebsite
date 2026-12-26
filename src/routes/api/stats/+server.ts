import { json, type RequestHandler } from '@sveltejs/kit'
import { safeInt } from '#lib/server/parse.ts'
import { loadStatsBatch } from '#lib/server/stats/load-batch.ts'

const STATS_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300'

export const GET: RequestHandler = async ({ url, setHeaders }) => {
  const batchId = url.searchParams.get('batchId')
  const onlyMatched = url.searchParams.get('onlyMatched') === 'true'
  const limit = Math.min(500, Math.max(1, safeInt(url.searchParams.get('limit'), 100)))
  const sort = (url.searchParams.get('sort') ?? 'acs').toLowerCase()

  const result = await loadStatsBatch({ batchId, onlyMatched, limit, sort })
  if (result.batch) setHeaders({ 'cache-control': STATS_CACHE_CONTROL })
  return json(result)
}
