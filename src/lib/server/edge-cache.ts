import { dangerouslyDeleteByTag } from '@vercel/functions'
import { runInBackground } from '#lib/server/background.ts'
import { readTimeZone } from '#lib/server/time-zone.ts'

/*
 * Vercel's CDN ignores cookies, so whatever it stores reaches signed-in visitors too. Only the
 * signed-out version of a page is ever stored; a signed-in browser that receives one loads its
 * own data over it (src/lib/restore-viewer.ts). Client navigations are never stored.
 */

/**
 * Public pages. Not /stats: it reopens each visitor's last table from a cookie, which the CDN
 * can't tell apart. A load sets `locals.skipEdgeCache` when its result shouldn't be stored.
 */
const EDGE_PAGES = new Set([
  '/',
  '/articles',
  '/articles/[slug]',
  '/compare',
  '/events',
  '/events/[seasonCode]',
  '/faq',
  '/hall-of-fame',
  '/leaderboard',
  '/matches',
  '/matches/[id]',
  '/pickems',
  '/pickems/[seasonCode]',
  '/players/[id]',
  '/rulebook',
  '/team-balance',
  '/teams/[id]',
])

export type EdgeTag =
  | 'pages'
  | 'articles'
  | 'matches'
  | 'leaderboard'
  | 'players'
  | 'teams'
  | 'events'
  | 'pickems'
  | 'stats'
  | 'content'
  | 'signups'

const ROUTE_TAGS: Record<string, EdgeTag[]> = {
  '/': ['pages', 'articles', 'matches', 'leaderboard', 'pickems', 'signups'],
  '/articles': ['pages', 'articles'],
  '/articles/[slug]': ['pages', 'articles'],
  '/compare': ['pages', 'players', 'teams', 'stats'],
  '/events': ['pages', 'events'],
  '/events/[seasonCode]': ['pages', 'events', 'matches', 'leaderboard'],
  '/faq': ['pages', 'content'],
  '/hall-of-fame': ['pages', 'players', 'events'],
  '/leaderboard': ['pages', 'leaderboard', 'matches'],
  '/matches': ['pages', 'matches', 'pickems'],
  '/matches/[id]': ['pages', 'matches', 'pickems'],
  '/pickems': ['pages', 'pickems'],
  '/pickems/[seasonCode]': ['pages', 'pickems', 'matches'],
  '/players/[id]': ['pages', 'players', 'stats', 'matches'],
  '/rulebook': ['pages', 'content'],
  '/team-balance': ['pages', 'signups'],
  '/teams/[id]': ['pages', 'teams', 'matches', 'leaderboard', 'pickems'],
}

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
  const tags = ROUTE_TAGS[event.route?.id ?? ''] ?? ['pages']
  response.headers.set('vercel-cache-tag', tags.join(','))
}

/** Drop stored pages matching one or more tags. Does nothing outside Vercel. */
export function clearEdgeTags(...tags: EdgeTag[]) {
  if (tags.length === 0) return
  // Deleted, not marked stale: a stale page would still be shown to the next visitor.
  runInBackground('Clearing the edge cache', async () =>
    Promise.all(tags.map((tag) => dangerouslyDeleteByTag(tag)))
  )
}

/** Drop every stored page. Does nothing outside Vercel. */
export function clearEdgePages() {
  clearEdgeTags('pages')
}
