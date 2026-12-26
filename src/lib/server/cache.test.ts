import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TtlCache, cacheForGuests, cacheForNonAdmins } from './cache'

describe('TtlCache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns a stored value before it expires', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)
    expect(cache.get('a')).toBe(1)
  })

  it('returns undefined for a missing key', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    expect(cache.get('nope')).toBeUndefined()
  })

  it('expires entries once the ttl elapses', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)

    vi.advanceTimersByTime(999)
    expect(cache.get('a')).toBe(1)

    vi.advanceTimersByTime(2)
    expect(cache.get('a')).toBeUndefined()
  })

  it('drops the expired entry rather than leaking it', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)
    vi.advanceTimersByTime(1001)

    cache.get('a')
    expect(cache.size).toBe(0)
  })

  it('evicts the least recently used entry past maxEntries', () => {
    const cache = new TtlCache<number>({ ttlMs: 10_000, maxEntries: 2 })
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('c', 3)

    expect(cache.size).toBe(2)
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBe(2)
    expect(cache.get('c')).toBe(3)
  })

  it('counts a read as recent use for eviction ordering', () => {
    const cache = new TtlCache<number>({ ttlMs: 10_000, maxEntries: 2 })
    cache.set('a', 1)
    cache.set('b', 2)

    // Touch 'a' so 'b' becomes the least recently used.
    cache.get('a')
    cache.set('c', 3)

    expect(cache.get('a')).toBe(1)
    expect(cache.get('b')).toBeUndefined()
  })

  it('overwrites an existing key without growing', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)
    cache.set('a', 2)

    expect(cache.size).toBe(1)
    expect(cache.get('a')).toBe(2)
  })

  it('resets the ttl when a key is overwritten', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)

    vi.advanceTimersByTime(900)
    cache.set('a', 2)

    vi.advanceTimersByTime(900)
    expect(cache.get('a')).toBe(2)
  })

  it('deletes and clears', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('a', 1)
    cache.set('b', 2)

    cache.delete('a')
    expect(cache.get('a')).toBeUndefined()
    expect(cache.size).toBe(1)

    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('deletes only keys matching a prefix', () => {
    const cache = new TtlCache<number>({ ttlMs: 1000 })
    cache.set('pickem-shared:s5', 1)
    cache.set('pickem-shared:s4', 2)
    cache.set('standings:s5', 3)

    cache.deleteByPrefix('pickem-shared:')
    expect(cache.get('pickem-shared:s5')).toBeUndefined()
    expect(cache.get('pickem-shared:s4')).toBeUndefined()
    expect(cache.get('standings:s5')).toBe(3)
  })

  describe('wrap', () => {
    it('runs the loader on a miss and caches the result', async () => {
      const cache = new TtlCache<number>({ ttlMs: 1000 })
      const load = vi.fn().mockResolvedValue(42)

      expect(await cache.wrap('a', load)).toBe(42)
      expect(await cache.wrap('a', load)).toBe(42)
      expect(load).toHaveBeenCalledTimes(1)
    })

    it('runs the loader again once the entry expires', async () => {
      const cache = new TtlCache<number>({ ttlMs: 1000 })
      const load = vi.fn().mockResolvedValue(42)

      await cache.wrap('a', load)
      vi.advanceTimersByTime(1001)
      await cache.wrap('a', load)

      expect(load).toHaveBeenCalledTimes(2)
    })

    it('does not cache a rejected loader', async () => {
      const cache = new TtlCache<number>({ ttlMs: 1000 })
      const load = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(7)

      await expect(cache.wrap('a', load)).rejects.toThrow('boom')
      expect(cache.size).toBe(0)
      expect(await cache.wrap('a', load)).toBe(7)
    })

    it('runs one load for concurrent misses, and shares its failure', async () => {
      const cache = new TtlCache<number>({ ttlMs: 1000 })
      const load = vi.fn(async () => 42)
      expect(await Promise.all([cache.wrap('a', load), cache.wrap('a', load)])).toEqual([42, 42])
      expect(load).toHaveBeenCalledTimes(1)

      const failing = vi.fn(() => Promise.reject(new Error('down')))
      const results = await Promise.allSettled([cache.wrap('b', failing), cache.wrap('b', failing)])
      expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
      expect(failing).toHaveBeenCalledTimes(1)
      expect(await cache.wrap('b', async () => 1)).toBe(1)
    })

    it.each(['delete', 'clear'] as const)(
      'does not keep a load that %s() overtook',
      async (method) => {
        const cache = new TtlCache<string>({ ttlMs: 1000 })
        let finish = (_: string) => {}
        const stale = cache.wrap('a', () => new Promise<string>((resolve) => (finish = resolve)))
        cache[method]('a')

        // A reader after the invalidation must not join the older read.
        expect(await cache.wrap('a', async () => 'new')).toBe('new')
        finish('old')
        expect(await stale).toBe('old')
        expect(cache.get('a')).toBe('new')
      }
    )

    it('skips storing a value `keep` rejects', async () => {
      const cache = new TtlCache<string | null>({ ttlMs: 1000 })
      const found = (value: string | null) => value !== null
      expect(await cache.wrap('a', async () => null, found)).toBeNull()
      expect(await cache.wrap('a', async () => 'id', found)).toBe('id')
      expect(await cache.wrap('a', async () => 'other', found)).toBe('id')
    })
  })
})

describe('cacheForGuests', () => {
  const member = { sub: 'discord|1', role: 'user' } as App.Locals['user']

  it('loads once for signed-out visitors', async () => {
    const load = vi.fn(async () => 'guest page')
    expect(await cacheForGuests(null, 'once', load)).toBe('guest page')
    expect(await cacheForGuests(null, 'once', load)).toBe('guest page')
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('never gives a signed-in visitor the signed-out copy, or the reverse', async () => {
    await cacheForGuests(null, 'viewer', async () => 'guest page')
    expect(await cacheForGuests(member, 'viewer', async () => 'member page')).toBe('member page')
    expect(await cacheForGuests(null, 'viewer', async () => 'reloaded')).toBe('guest page')

    await cacheForGuests(member, 'member-first', async () => 'member page')
    expect(await cacheForGuests(null, 'member-first', async () => 'guest page')).toBe('guest page')
  })

  it('does not store a failed load or a result `keep` rejects', async () => {
    const failing = cacheForGuests(null, 'failed', () => Promise.reject(new Error('down')))
    await expect(failing).rejects.toThrow('down')
    expect(await cacheForGuests(null, 'failed', async () => 'back')).toBe('back')

    const hasRows = (rows: number[]) => rows.length > 0
    expect(await cacheForGuests(null, 'empty', async () => [], hasRows)).toEqual([])
    expect(await cacheForGuests(null, 'empty', async () => [1], hasRows)).toEqual([1])
  })
})

describe('cacheForNonAdmins', () => {
  const user = (role: string) => ({ sub: `discord|${role}`, role }) as App.Locals['user']

  it('shares one load between guests and members, and always reloads for admins', async () => {
    const load = vi.fn(async () => 'page')
    await cacheForNonAdmins(null, 'shared', load)
    await cacheForNonAdmins(user('player'), 'shared', load)
    expect(load).toHaveBeenCalledTimes(1)

    expect(await cacheForNonAdmins(user('admin'), 'shared', async () => 'admin page')).toBe(
      'admin page'
    )
    expect(await cacheForNonAdmins(user('player'), 'shared', load)).toBe('page')
  })

  it('does not reuse a page stored by cacheForGuests under the same key', async () => {
    await cacheForGuests(null, 'same-key', async () => 'guest page')
    expect(await cacheForNonAdmins(user('player'), 'same-key', async () => 'shared page')).toBe(
      'shared page'
    )
  })
})
