import { AsyncLocalStorage } from 'node:async_hooks'
import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
import { TIME_ZONE_COOKIE } from '#lib/time-zone.ts'

/*
 * Dates on the server render in the reader's own time zone, so the page
 * doesn't flash UTC times until the browser takes over. The browser saves its
 * zone in a cookie (see the root layout); each request runs inside
 * `withTimeZone`, and every date formatted without an explicit `timeZone`
 * during that request uses it. Formatting that names a zone (league time,
 * calendar days read as UTC) is left alone.
 */

const requestZone = new AsyncLocalStorage<string>()
const validZoneCache = new Map<string, string | null>()
const MAX_ZONE_CACHE = 500

/** The zone from the cookie, when it is a real IANA zone; otherwise null. */
export function readTimeZone(value: string | undefined): string | null {
  if (!value || value.length > 64) return null
  const cached = validZoneCache.get(value)
  if (cached !== undefined) return cached
  let resolved: string | null
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    resolved = null
  }
  if (validZoneCache.size >= MAX_ZONE_CACHE) validZoneCache.clear()
  validZoneCache.set(value, resolved)
  return resolved
}

/**
 * The zone a request renders in: the reader's own. League time is the fallback,
 * as most players are in North America.
 */
export function requestTimeZone(cookie: string | undefined): string {
  return readTimeZone(cookie) ?? LEAGUE_TIME_ZONE
}

export function withTimeZone<T>(timeZone: string, run: () => T): T {
  return requestZone.run(timeZone, run)
}

export { TIME_ZONE_COOKIE }

type DateTimeOptions = Intl.DateTimeFormatOptions | undefined

function withZone(options: DateTimeOptions): DateTimeOptions {
  const zone = requestZone.getStore()
  if (!zone || options?.timeZone) return options
  return { ...options, timeZone: zone }
}

let installed = false

/** Default every date format without a `timeZone` to the request's zone. Server only. */
export function installRequestTimeZone() {
  if (installed) return
  installed = true

  const NativeFormat = Intl.DateTimeFormat
  const ZonedFormat = function (
    this: unknown,
    locales?: string | string[],
    options?: Intl.DateTimeFormatOptions
  ) {
    return new NativeFormat(locales, withZone(options))
  } as unknown as typeof Intl.DateTimeFormat
  Object.defineProperties(ZonedFormat, Object.getOwnPropertyDescriptors(NativeFormat))
  Intl.DateTimeFormat = ZonedFormat

  const proto = Date.prototype
  for (const method of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'] as const) {
    const native = proto[method]
    proto[method] = function (
      this: Date,
      locales?: string | string[],
      options?: Intl.DateTimeFormatOptions
    ) {
      return native.call(this, locales, withZone(options))
    }
  }
}
