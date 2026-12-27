import { redirect } from '@sveltejs/kit'
import type { Handle, HandleServerError } from '@sveltejs/kit/hooks'
import { readSessionCookie, renewSessionCookieIfStale } from '#lib/server/auth/session.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { adminCountsCache, clearPageCaches, profileRoleCache } from '#lib/server/cache.ts'
import { edgeTimeZone, storeAtEdge } from '#lib/server/edge-cache.ts'
import { watchSync } from '#lib/server/discord-events/heartbeat.ts'
import { installErrorAlerts } from '#lib/server/error-alerts.ts'
import { enforceLocalRateLimit } from '#lib/server/rate-limit.ts'
import {
  TIME_ZONE_COOKIE,
  installRequestTimeZone,
  requestTimeZone,
  withTimeZone,
} from '#lib/server/time-zone.ts'

// Dates render in each reader's time zone (src/lib/server/time-zone.ts).
installRequestTimeZone()
// Server errors also go to a private Discord channel (src/lib/server/error-alerts.ts).
installErrorAlerts()

/**
 * Unexpected errors. Errors a route raised on purpose with `error()` (kind `app`) and addresses
 * that don't exist are not worth logging. Other bad requests (mostly bots posting to pages
 * without a form) are logged as warnings, which don't alert.
 */
export const handleError: HandleServerError = ({ kind, error, event }) => {
  if (kind === 'app') return
  const status = kind === 'unknown' ? 500 : error.status
  if (status === 404) return
  const log = status < 500 ? console.warn : console.error
  log(`Unhandled error in ${event.request.method} ${event.route.id}:`, error)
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
  watchSync(event.url.pathname)
  const session = await readSessionCookie(event.cookies)

  event.locals.session = session

  if (session) {
    await renewSessionCookieIfStale(event.cookies, session)

    // Cached: this lookup runs on every authenticated request, and a role
    // changes far less often than a page is loaded.
    const profile = await profileRoleCache.wrap(session.sub, async () => {
      const { data } = await supabaseAdmin
        .from('profiles')
        .select('id, role, display_name, discord_username')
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

      return {
        id: data.id as string,
        role: data.role,
        display_name: (data.display_name as string | null) ?? null,
        discord_username: (data.discord_username as string | null) ?? null,
      }
    })

    event.locals.user = {
      sub: session.sub,
      name: session.name,
      picture: session.picture,
      // The profile follows renames on Discord; the session keeps the name from login.
      discord_username: profile?.discord_username ?? session.discord_username,
      role: profile?.role || 'user',
      profileId: profile?.id ?? null,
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
  } else if (pathname.startsWith('/og/')) {
    // OG card endpoints rasterize SVG + resize remote images with Sharp; cap
    // uncached query-string floods per caller.
    enforceLocalRateLimit(rateLimitKey(event, 'og:read'), {
      limit: 60,
      windowMs: 60_000,
      message: 'Too many requests. Please slow down.',
    })
  }

  // Signed-out copies of public pages may be stored by the CDN; see edge-cache.ts.
  const edgeZone = edgeTimeZone(event)
  const timeZone = edgeZone ?? requestTimeZone(event.cookies.get(TIME_ZONE_COOKIE))
  const response = await withTimeZone(timeZone, () => resolve(event))
  if (edgeZone) storeAtEdge(event, response)
  // Only clear caches when an admin write wasn't rejected before mutating (4xx).
  // Internal moderation queues (bug reports, review flags, comment reports) and
  // comment votes don't alter public page caches — only clear the admin badge counts.
  if (
    event.locals.user?.role === 'admin' &&
    WRITE_METHODS.has(event.request.method) &&
    !(response.status >= 400 && response.status < 500)
  ) {
    if (/^\/api\/admin\/(bug-reports|review-flags|comment-reports)(\/|$)/.test(pathname)) {
      adminCountsCache.clear()
    } else if (
      /^\/(admin|api\/admin|api\/comments)(\/|$)/.test(pathname) &&
      pathname !== '/api/comments/vote'
    ) {
      clearPageCaches()
    }
  }
  return response
}
