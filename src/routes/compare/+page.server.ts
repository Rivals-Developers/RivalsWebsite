import type { PageServerLoad } from './$types'
import { cacheForNonAdmins } from '#lib/server/cache.ts'
import { parseCompareIds, parseCompareKind } from '#lib/compare.ts'
import { loadComparison } from '#lib/server/compare/load.ts'
import { getValorantMapList } from '#lib/server/valorant/maps.ts'
import { loadCompareSuggestions } from '#lib/server/compare/suggestions.ts'

export type { CompareEntity, StatsRow } from '#lib/server/compare/load.ts'

export const load: PageServerLoad = ({ url, fetch, locals }) => {
  const query = ['type', 'ids', 'batchId'].map((name) => url.searchParams.get(name))
  return cacheForNonAdmins(locals.user, `compare:${JSON.stringify(query)}`, () =>
    loadCompare(url, fetch)
  )
}

async function loadCompare(url: URL, fetch: typeof globalThis.fetch) {
  const kind = parseCompareKind(url.searchParams.get('type'))
  // Map art only illustrates the team Map pool chart. The list is cached for
  // the server's lifetime; a failed fetch yields [] and the chart shows names.
  const requestedIds = parseCompareIds(url.searchParams.get('ids'))
  const [comparison, maps, suggestions] = await Promise.all([
    loadComparison({
      kind,
      requestedIds,
      requestedBatch: url.searchParams.get('batchId'),
      fetch,
    }),
    kind === 'teams' ? getValorantMapList() : Promise.resolve([]),
    // Starting points, only while there is nothing to compare yet.
    requestedIds.length < 2
      ? loadCompareSuggestions(kind, fetch).catch((err) => {
          console.error('Failed to load compare suggestions:', err)
          return null
        })
      : Promise.resolve(null),
  ])
  // The card data only feeds the og:image; the page renders from the rest.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { card, ...data } = comparison
  const mapArt: Record<string, string> = {}
  for (const map of maps) mapArt[map.displayName.toLowerCase()] = map.listViewIcon
  return { ...data, mapArt, suggestions }
}
