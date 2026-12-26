import { dangerouslyDeleteByTag } from '@vercel/functions'
import { runInBackground } from '#lib/server/background.ts'
import { readTimeZone } from '#lib/server/time-zone.ts'

/*
 * Vercel's CDN ignores cookies, so whatever it stores reaches signed-in visitors too. Only the
 * signed-out version of a page is ever stored; a signed-in browser that receives one loads its
 * own data over it (src/lib/restore-viewer.ts). Client navigations are never stored.
 */

/** Public pages. A load sets `locals.skipEdgeCache` when its result shouldn't be stored. */
const EDGE_PAGES = new Set([
  '/',
  '/articles',
  '/articles/[slug]',
  '/events',
  '/events/[seasonCode]',
  '/hall-of-fame',
  '/leaderboard',
  '/matches',
  '/matches/[id]',
  '/players/[id]',
  '/teams/[id]',
])

const TAG = 'pages'
/** Set by Vercel from the visitor's address. */
const ZONE_HEADER = 'x-vercel-ip-timezone'

type EdgeEvent = {
  request: Request
  route: { id: string | null }
  isDataRequest: boolean
  locals: App.Locals
}

/**
 * The time zone to render a storable page in, or null when this request's page can't be stored.
 * It comes from the address and not the `tz` cookie, because the CDN can tell only the former
 * apart. The browser corrects the dates of a reader whose own zone differs.
 */
export function edgeTimeZone(event: EdgeEvent): string | null {
  if (event.request.method !== 'GET' || event.isDataRequest || event.locals.user) return null
  if (!EDGE_PAGES.has(event.route?.id ?? '')) return null
  return readTimeZone(event.request.headers.get(ZONE_HEADER) ?? undefined)
}

/** Let the CDN keep this page for a minute, then serve it while fetching a new one. */
export function storeAtEdge(event: EdgeEvent, response: Response) {
  if (response.status !== 200 || event.locals.skipEdgeCache) return
  if (response.headers.has('set-cookie')) return
  // Vercel strips `s-maxage` and `stale-while-revalidate`, so browsers always ask again.
  response.headers.set(
    'cache-control',
    'public, max-age=0, s-maxage=60, stale-while-revalidate=300'
  )
  response.headers.append('vary', ZONE_HEADER)
  response.headers.set('vercel-cache-tag', TAG)
}

/** Drop every stored page. Does nothing outside Vercel. */
export function clearEdgePages() {
  // Deleted, not marked stale: a stale page would still be shown to the next visitor.
  runInBackground('Clearing the edge cache', async () => dangerouslyDeleteByTag(TAG))
}
