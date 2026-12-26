import type { SearchIndex } from '#lib/search.ts'

// One fetch per page load, shared by every open of the palette.
let indexPromise: Promise<SearchIndex> | null = null

/** Start loading the index (on hover or focus of the trigger, say) so the first open is instant. */
export function prefetchSearchIndex(): Promise<SearchIndex> {
  indexPromise ??= fetch('/api/search')
    .then((res) => {
      if (!res.ok) throw new Error(`Search index failed: ${res.status}`)
      return res.json() as Promise<SearchIndex>
    })
    .catch((err) => {
      // Let the next open retry instead of caching the failure.
      indexPromise = null
      throw err
    })
  return indexPromise
}
