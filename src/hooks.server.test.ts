import type { RequestEvent } from '@sveltejs/kit'
import { describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({
  current: null as { sub: string; discord_username?: string } | null,
}))

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))
vi.mock('#lib/server/auth/session.ts', () => ({
  readSessionCookie: async () => session.current,
  renewSessionCookieIfStale: async () => {},
}))

import { cacheForGuests, profileRoleCache } from '#lib/server/cache.ts'
import { handle, handleError } from './hooks.server'

/** What a signed-out GET renders: the headers, and an hour in the request's time zone. */
async function guestGet(pathname: string, isDataRequest = false) {
  const event = {
    url: new URL(pathname, 'https://rivals.test'),
    request: new Request(new URL(pathname, 'https://rivals.test')),
    cookies: { get: (name: string) => (name === 'tz' ? 'America/New_York' : undefined) },
    locals: {},
    isDataRequest,
  } as unknown as RequestEvent
  return handle({
    event,
    resolve: async () =>
      new Response(
        new Date('2026-12-13T20:00:00Z').toLocaleString('en-US', {
          hour: 'numeric',
          hour12: false,
        }),
        { headers: isDataRequest ? { 'cache-control': 'private, no-store' } : {} }
      ),
  })
}

const PAGES = [
  '/leaderboard',
  '/stats',
  '/events',
  '/events/rivals4',
  '/hall-of-fame',
  '/faq',
  '/rulebook',
  '/teams/1',
  '/compare',
  '/articles',
]

describe('page caching', () => {
  it.each(PAGES)(
    'does not let the CDN store %s without a zone it can tell apart',
    async (pathname) => {
      const response = await guestGet(pathname)
      expect(response.headers.get('cache-control') ?? '').not.toMatch(/public|s-maxage/)
    }
  )

  it('leaves client navigations uncacheable', async () => {
    const response = await guestGet('/leaderboard', true)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it("renders signed-out pages in the reader's own time zone", async () => {
    expect(await (await guestGet('/events')).text()).toBe('15')
  })
})

describe('pages the CDN may store', () => {
  type Options = {
    route?: string
    method?: string
    zone?: string | null
    data?: boolean
    sub?: string
    status?: number
    headers?: Record<string, string>
    skip?: boolean
  }
  async function get(options: Options = {}) {
    const { route = '/players/[id]', method = 'GET', zone = 'America/Los_Angeles' } = options
    const url = new URL('https://rivals.test/players/1')
    if (options.sub) profileRoleCache.set(options.sub, { id: 'p1', role: 'user' })
    session.current = options.sub ? { sub: options.sub } : null
    const event = {
      url,
      route: { id: route },
      request: new Request(url, {
        method,
        headers: zone ? { 'x-vercel-ip-timezone': zone } : {},
      }),
      cookies: { get: (name: string) => (name === 'tz' ? 'America/New_York' : undefined) },
      locals: {} as App.Locals,
      isDataRequest: options.data ?? false,
    }
    const response = await handle({
      event: event as unknown as RequestEvent,
      resolve: async () => {
        if (options.skip) event.locals.skipEdgeCache = true
        const hour = new Date('2026-12-13T20:00:00Z').toLocaleString('en-US', {
          hour: 'numeric',
          hour12: false,
        })
        return new Response(hour, { status: options.status ?? 200, headers: options.headers })
      },
    })
    session.current = null
    return response
  }
  const stored = (response: Response) =>
    /s-maxage/.test(response.headers.get('cache-control') ?? '')

  it('stores a signed-out page per time zone, rendered in that zone, with scoped cache tags', async () => {
    const response = await get()
    expect(stored(response)).toBe(true)
    expect(response.headers.get('vary')).toContain('x-vercel-ip-timezone')
    expect(response.headers.get('vercel-cache-tag')).toBe('pages,players,stats,matches')
    expect(await response.text()).toBe('12')
  })

  it.each(['/compare', '/rulebook', '/faq', '/pickems', '/pickems/[seasonCode]', '/team-balance'])(
    'stores %s at the edge',
    async (route) => {
      const response = await get({ route })
      expect(stored(response)).toBe(true)
    }
  )

  it.each<[string, Options]>([
    ['a signed-in page', { sub: 'member' }],
    ['a client navigation', { data: true }],
    ['a form post', { method: 'POST' }],
    ['a page not on the list', { route: '/scrims' }],
    ['the stats page, which reopens a table from a cookie', { route: '/stats' }],
    ['a missing page', { status: 404 }],
    ['a page that sets a cookie', { headers: { 'set-cookie': 'a=b' } }],
    ['a page its load held back', { skip: true }],
    ['a page with no known zone', { zone: null }],
  ])('never stores %s', async (_name, options) => {
    expect(stored(await get(options))).toBe(false)
  })
})

describe('shared pages after a change', () => {
  /** Whether a guest page cached before this request is still served after it. */
  async function survives(role: string, method: string, pathname: string, status = 200) {
    const sub = `cache-test|${role}`
    profileRoleCache.set(sub, { role })
    const key = `${role} ${method} ${pathname} ${status}`
    await cacheForGuests(null, key, async () => 'before')
    session.current = { sub }
    const url = new URL(pathname, 'https://rivals.test')
    await handle({
      event: {
        url,
        request: new Request(url, { method }),
        cookies: { get: () => undefined },
        getClientAddress: () => '127.0.0.1',
        locals: {},
      } as unknown as RequestEvent,
      resolve: async () => new Response(null, { status }),
    })
    session.current = null
    return (await cacheForGuests(null, key, async () => 'after')) === 'before'
  }

  it.each<[string, string, string, boolean, number?]>([
    ['admin', 'DELETE', '/api/admin/matches/m1', false],
    ['admin', 'POST', '/admin/teams', false],
    ['admin', 'GET', '/api/admin/matches', true],
    ['user', 'DELETE', '/api/admin/matches/m1', true],
    ['user', 'POST', '/api/comments', true],
    ['admin', 'DELETE', '/api/comments', false],
    ['admin', 'POST', '/api/comments/vote', true],
    ['admin', 'PATCH', '/api/admin/bug-reports', true],
    ['admin', 'PATCH', '/api/admin/review-flags', true],
    ['admin', 'PATCH', '/api/admin/comment-reports', true],
    ['admin', 'DELETE', '/api/admin/matches/m1', true, 400],
    ['admin', 'POST', '/api/commentsx', true],
  ])('%s %s %s keeps them: %s', async (role, method, pathname, kept, status) => {
    expect(await survives(role, method, pathname, status)).toBe(kept)
  })
})

describe('error logging', () => {
  const event = {
    request: new Request('https://rivals.test/api/x', { method: 'POST' }),
    route: { id: '/api/x' },
  }
  /** Which console methods an error reaches. `console.error` posts to Discord. */
  async function logged(input: { kind: string; error: unknown }) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    await handleError({ ...input, event } as unknown as Parameters<typeof handleError>[0])
    const calls = { warn: warn.mock.calls.length, error: error.mock.calls.length }
    warn.mockRestore()
    error.mockRestore()
    return calls
  }

  it.each([
    ['a crash', { kind: 'unknown', error: new Error('boom') }, { warn: 0, error: 1 }],
    ['error(502) from a route', { kind: 'app', error: { status: 502 } }, { warn: 0, error: 0 }],
    ['a missing page', { kind: 'framework', error: { status: 404 } }, { warn: 0, error: 0 }],
    ['a bad request', { kind: 'framework', error: { status: 405 } }, { warn: 1, error: 0 }],
  ])('handles %s', async (_name, input, expected) => {
    expect(await logged(input)).toEqual(expected)
  })
})

describe('OG route rate limiting', () => {
  it('throttles bursts against /og/* after 60 requests per minute per caller', async () => {
    const makeEvent = () =>
      ({
        url: new URL('https://rivals.test/og/leaderboard.png?v=burst'),
        request: new Request('https://rivals.test/og/leaderboard.png?v=burst'),
        cookies: { get: () => undefined },
        locals: {},
        isDataRequest: false,
        getClientAddress: () => '203.0.113.42',
      }) as unknown as RequestEvent

    for (let i = 0; i < 60; i++) {
      const res = await handle({
        event: makeEvent(),
        resolve: async () => new Response('ok'),
      })
      expect(res.status).toBe(200)
    }

    await expect(
      handle({
        event: makeEvent(),
        resolve: async () => new Response('ok'),
      })
    ).rejects.toMatchObject({ status: 429 })
  })
})

it('shows the Discord name saved on the profile, not the one from login', async () => {
  profileRoleCache.set('renamed', { id: 'p1', role: 'user', discord_username: 'new_name' })
  session.current = { sub: 'renamed', discord_username: 'old_name' }
  const url = new URL('https://rivals.test/')
  const event = {
    url,
    route: { id: '/' },
    request: new Request(url),
    cookies: { get: () => undefined },
    locals: {} as App.Locals,
    isDataRequest: false,
  }
  await handle({ event: event as unknown as RequestEvent, resolve: async () => new Response('') })
  session.current = null
  expect(event.locals.user?.discord_username).toBe('new_name')
})
