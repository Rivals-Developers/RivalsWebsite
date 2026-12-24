import type { RequestEvent } from '@sveltejs/kit'
import { describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))
vi.mock('#lib/server/auth/session.ts', () => ({
  readSessionCookie: async () => null,
  renewSessionCookieIfStale: async () => {},
}))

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
  // Vercel's CDN ignores cookies: a stored signed-out page would be served to
  // signed-in visitors as well.
  it.each(PAGES)('does not let the CDN store %s', async (pathname) => {
    const response = await guestGet(pathname)
    expect(response.headers.get('cache-control') ?? '').not.toMatch(/public|s-maxage/)
  })

  it('leaves client navigations uncacheable', async () => {
    const response = await guestGet('/leaderboard', true)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it("renders signed-out pages in the reader's own time zone", async () => {
    expect(await (await guestGet('/events')).text()).toBe('15')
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
