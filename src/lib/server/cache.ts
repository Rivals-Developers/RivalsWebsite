import { clearEdgePages, clearEdgeTags } from '#lib/server/edge-cache.ts'

type Entry<T> = {
  value: T
  /** Epoch ms after which the entry is stale. */
  expiresAt: number
}

type CacheOptions = {
  /** Time to live in milliseconds. */
  ttlMs: number
  /** Maximum entries retained; least-recently-used are evicted first. */
  maxEntries?: number
}

const DEFAULT_MAX_ENTRIES = 500

/**
 * In-memory TTL cache with LRU eviction.
 *
 * Scope is a single server process — a multi-instance deployment gets one
 * cache per instance, which is fine for read-through caching of public data
 * but means invalidation is best-effort rather than global.
 */
export class TtlCache<T> {
  #entries = new Map<string, Entry<T>>()
  /** Loads under way, so concurrent misses share one. */
  #loading = new Map<string, Promise<T>>()
  #ttlMs: number
  #maxEntries: number

  constructor(options: CacheOptions) {
    this.#ttlMs = options.ttlMs
    this.#maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  }

  get(key: string): T | undefined {
    const entry = this.#entries.get(key)
    if (!entry) return undefined

    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(key)
      return undefined
    }

    // Re-insert so Map iteration order tracks recency for eviction.
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    return entry.value
  }

  set(key: string, value: T): void {
    if (this.#entries.has(key)) this.#entries.delete(key)
    this.#entries.set(key, { value, expiresAt: Date.now() + this.#ttlMs })

    while (this.#entries.size > this.#maxEntries) {
      // Map preserves insertion order, so the first key is the least recent.
      const oldest = this.#entries.keys().next()
      if (oldest.done) break
      this.#entries.delete(oldest.value)
    }
  }

  /** Also abandons a load under way: it may have read the data before the change. */
  delete(key: string): void {
    this.#entries.delete(key)
    this.#loading.delete(key)
  }

  /** Drop every entry and in-flight load whose key starts with `prefix`. */
  deleteByPrefix(prefix: string): void {
    for (const key of this.#entries.keys()) {
      if (key.startsWith(prefix)) this.#entries.delete(key)
    }
    for (const key of this.#loading.keys()) {
      if (key.startsWith(prefix)) this.#loading.delete(key)
    }
  }

  clear(): void {
    this.#entries.clear()
    this.#loading.clear()
  }

  get size(): number {
    return this.#entries.size
  }

  /**
   * Read through the cache, computing and storing the value on a miss.
   *
   * Concurrent misses for the same key share one load, so a burst of visitors
   * costs one read. A failed load is not stored, nor is a value `keep` rejects.
   */
  async wrap(
    key: string,
    load: () => Promise<T>,
    keep: (value: T) => boolean = () => true
  ): Promise<T> {
    const hit = this.get(key)
    if (hit !== undefined) return hit

    const underway = this.#loading.get(key)
    if (underway) return underway

    const loading = load()
    this.#loading.set(key, loading)
    try {
      const value = await loading
      // Invalidated while loading: hand it to its caller, but don't store it.
      if (this.#loading.get(key) === loading && keep(value)) this.set(key, value)
      return value
    } finally {
      if (this.#loading.get(key) === loading) this.#loading.delete(key)
    }
  }
}

/**
 * Profile role lookup, hit on every authenticated request in hooks.server.ts.
 * Longer than the 45s header bell poll so idle tabs hit the cache; role and
 * ban changes call `invalidateProfileRole` explicitly.
 */
export const profileRoleCache = new TtlCache<{
  id?: string
  role: string
  display_name?: string | null
  discord_username?: string | null
} | null>({
  ttlMs: 120_000,
  maxEntries: 2000,
})

/** Admin pending review queue counts — shared across header navs and bell polls. */
export const adminCountsCache = new TtlCache<[number, number, number, number, number, number]>({
  ttlMs: 60_000,
  maxEntries: 4,
})

/** Per-player unread notification badge counts, shared across layout loads and bell polls. */
export const unreadCountCache = new TtlCache<number>({
  ttlMs: 60_000,
  maxEntries: 2000,
})

/** Public read-heavy page data: leaderboard, stats, events. */
export const publicDataCache = new TtlCache<unknown>({
  ttlMs: 60_000,
  maxEntries: 200,
})

/** Whole pages by URL. Kept apart so odd URLs can't evict `publicDataCache`. */
const guestPageCache = new TtlCache<unknown>({
  ttlMs: 60_000,
  maxEntries: 200,
})

/**
 * Load page data, reusing it for a minute between signed-out visitors.
 * Signed-in visitors always load their own and never fill the cache.
 *
 * `key` must name everything the data depends on. A load that throws is not
 * stored; pass `keep` to also skip results that should not stick, such as an
 * empty page during an outage.
 */
export async function cacheForGuests<T>(
  user: App.Locals['user'],
  key: string,
  load: () => Promise<T>,
  keep: (value: T) => boolean = () => true
): Promise<T> {
  if (user) return load()
  return guestPageCache.wrap(
    `guest:${key}`,
    load,
    keep as (value: unknown) => boolean
  ) as Promise<T>
}

/**
 * Like `cacheForGuests`, but signed-in visitors share the copy too. Only for
 * data that is the same for everyone and that only admins edit; admins always
 * load their own, so they see their edits at once.
 */
export async function cacheForNonAdmins<T>(
  user: App.Locals['user'],
  key: string,
  load: () => Promise<T>,
  keep: (value: T) => boolean = () => true
): Promise<T> {
  if (user?.role === 'admin') return load()
  return guestPageCache.wrap(
    `shared:${key}`,
    load,
    keep as (value: unknown) => boolean
  ) as Promise<T>
}

/** Apply the same eligibility rule to shared page data and the rendered response. */
export async function cachePublicPage<T>(
  locals: App.Locals,
  key: string,
  load: () => Promise<T>,
  keep: (value: T) => boolean
): Promise<T> {
  const value = await cacheForNonAdmins(locals.user, key, load, keep)
  // Concurrent requests share a load, but each response needs its own decision.
  if (!keep(value)) locals.skipEdgeCache = true
  return value
}

/**
 * Drop every shared page after an admin changes something, so a deleted match or
 * a corrected score doesn't linger, here and on the CDN. Other server instances keep
 * theirs for up to a minute, and the CDN can store such a copy again.
 */
export function clearPageCaches() {
  guestPageCache.clear()
  publicDataCache.clear()
  adminCountsCache.clear()
  clearEdgePages()
}

/** Drop cached pick'em pages and match odds after a player saves picks or predictions. */
export function clearPickemCaches() {
  publicDataCache.deleteByPrefix('pickem-shared:')
  publicDataCache.delete('prediction-odds')
  guestPageCache.deleteByPrefix('guest:pickem:')
  guestPageCache.deleteByPrefix('shared:pickem:')
  clearEdgeTags('pickems')
}

/** Drop a cached profile role — call after any role or ban change. */
export function invalidateProfileRole(authSub: string | null | undefined) {
  if (authSub) profileRoleCache.delete(authSub)
}
