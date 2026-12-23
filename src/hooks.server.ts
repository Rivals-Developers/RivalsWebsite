import { redirect, type Handle, type HandleServerError } from '@sveltejs/kit'
import { readSessionCookie, renewSessionCookieIfStale } from '$lib/server/auth/session'
import { supabaseAdmin } from '$lib/supabase/admin'
import { profileRoleCache } from '$lib/server/cache'
import { installErrorAlerts } from '$lib/server/error-alerts'
import { enforceLocalRateLimit } from '$lib/server/rate-limit'
import {
  TIME_ZONE_COOKIE,
  installRequestTimeZone,
  requestTimeZone,
  withTimeZone,
} from '$lib/server/time-zone'

// Dates render in each reader's time zone (src/lib/server/time-zone.ts).
installRequestTimeZone()
// Server errors also go to a private Discord channel (src/lib/server/error-alerts.ts).
installErrorAlerts()

/** Unexpected errors. Addresses that don't exist are not worth an alert. */
export const handleError: HandleServerError = ({ error, event, status }) => {
  if (status === 404) return
  console.error(`Unhandled error in ${event.request.method} ${event.route.id}:`, error)
}

// Routes that require hard redirect to login (add paths here)
// Note: Pages with graceful "Login to Continue" UI don't need to be listed here
const protectedRoutes: string[] = []

// Check if a path matches any protected route
function isProtectedRoute(pathname: string): boolean {
  return protectedRoutes.some((route) => pathname === route || pathname.startsWith(route + '/'))
}

const DISCORD_INTERACTIONS_PATH = '/api/discord/interactions'

/** Methods that change state and therefore get the stricter budget. */
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])

/**
 * Public GET routes safe to cache at the CDN/browser for a short window.
 * Anything user-specific or admin-only is deliberately absent.
 */
const CACHEABLE_PAGES = [
  '/leaderboard',
  '/stats',
  '/events',
  '/hall-of-fame',
  '/faq',
  '/rulebook',
  '/teams',
  '/compare',
  '/articles',
]

function isCacheablePage(pathname: string): boolean {
  return CACHEABLE_PAGES.some((route) => pathname === route || pathname.startsWith(route + '/'))
}

/**
 * Identify the caller for rate limiting: the session subject when signed in,
 * otherwise the client address. Behind a proxy, `getClientAddress()` relies on
 * the adapter honoring X-Forwarded-For.
 */
function rateLimitKey(event: Parameters<Handle>[0]['event'], suffix: string): string {
  const sub = event.locals.session?.sub
  if (sub) return `${suffix}:user:${sub}`
  try {
    return `${suffix}:ip:${event.getClientAddress()}`
  } catch {
    return `${suffix}:ip:unknown`
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  const session = await readSessionCookie(event.cookies)

  event.locals.session = session

  if (session) {
    await renewSessionCookieIfStale(event.cookies, session)

    // Cached: this lookup runs on every authenticated request, and a role
    // changes far less often than a page is loaded.
    const profile = await profileRoleCache.wrap(session.sub, async () => {
      const { data } = await supabaseAdmin
        .from('profiles')
        .select('role, discord_username')
        .eq('auth0_sub', session.sub)
        .single()
      if (!data) return null

      // Profiles only started storing the Discord username at login recently;
      // a still-valid session has it, so fill it in for players who logged in
      // before then instead of waiting for their next login.
      if (!data.discord_username && session.discord_username) {
        const { error: backfillError } = await supabaseAdmin
          .from('profiles')
          .update({ discord_username: session.discord_username })
          .eq('auth0_sub', session.sub)
          .is('discord_username', null)
        if (backfillError) console.warn('Failed to backfill Discord username:', backfillError)
      }

      return { role: data.role }
    })

    event.locals.user = {
      sub: session.sub,
      name: session.name,
      picture: session.picture,
      discord_username: session.discord_username,
      role: profile?.role || 'user',
    }
  } else {
    event.locals.user = null
  }

  // Protect routes that require authentication
  if (isProtectedRoute(event.url.pathname) && !session) {
    // Store the original URL to redirect back after login
    const returnTo = encodeURIComponent(event.url.pathname + event.url.search)
    redirect(303, `/auth/login?returnTo=${returnTo}`)
  }

  // Rate limit the API surface. Individual endpoints keep their own tighter
  // budgets; this is the blanket ceiling that catches everything else.
  const pathname = event.url.pathname
  // Discord's interactions come from a handful of Discord addresses on behalf
  // of every member. They are signature-checked, so the blanket ceiling would
  // only throttle a busy server's slash commands and autocomplete.
  if (pathname.startsWith('/api/') && pathname !== DISCORD_INTERACTIONS_PATH) {
    if (WRITE_METHODS.has(event.request.method)) {
      enforceLocalRateLimit(rateLimitKey(event, 'api:write'), {
        limit: 60,
        windowMs: 60_000,
        message: 'Too many requests. Please slow down.',
      })
    } else {
      enforceLocalRateLimit(rateLimitKey(event, 'api:read'), {
        limit: 300,
        windowMs: 60_000,
        message: 'Too many requests. Please slow down.',
      })
    }
  }

  // A page the CDN may share between readers renders in league time; any
  // other page renders in the reader's own zone, as the browser will.
  const sharedCache = event.request.method === 'GET' && !session && isCacheablePage(pathname)
  const timeZone = requestTimeZone(event.cookies.get(TIME_ZONE_COOKIE), sharedCache)
  const response = await withTimeZone(timeZone, () => resolve(event))

  // Public, signed-out page reads can be served from cache briefly.
  // Signed-in responses vary per user, so they stay uncacheable.
  if (
    event.request.method === 'GET' &&
    !session &&
    response.status === 200 &&
    isCacheablePage(pathname)
  ) {
    response.headers.set(
      'cache-control',
      'public, max-age=0, s-maxage=60, stale-while-revalidate=300'
    )
  }

  return response
}
