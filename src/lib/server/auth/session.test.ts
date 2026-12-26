import { describe, expect, it, vi } from 'vitest'
import type { Cookies } from '@sveltejs/kit'
import { SignJWT } from 'jose'

vi.mock('$app/env', () => ({ dev: true }))
vi.mock('$env/dynamic/private', () => ({
  env: { AUTH_SESSION_SECRET: 'test-session-secret-key-at-least-32-bytes' },
}))

import {
  readSessionCookie,
  renewSessionCookieIfStale,
  SESSION_TTL_SECONDS,
  setSessionCookie,
} from './session'

function createCookies(): { cookies: Cookies; store: Map<string, string> } {
  const store = new Map<string, string>()
  const cookies = {
    get: (name: string) => store.get(name),
    set: (name: string, value: string) => void store.set(name, value),
    delete: (name: string) => void store.delete(name),
  } as unknown as Cookies
  return { cookies, store }
}

describe('session cookie', () => {
  it('stores only identity claims and keeps the cookie compact', async () => {
    const { cookies, store } = createCookies()
    const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS

    await setSessionCookie(cookies, {
      sub: 'oauth2|discord|12345',
      name: 'Player One',
      picture: 'https://cdn.discordapp.com/avatars/1/abc.png',
      discord_username: 'playerone',
      exp,
    })

    const raw = store.get('app_session')!
    expect(raw.length).toBeLessThan(600)

    const decoded = await readSessionCookie(cookies)
    expect(decoded).toMatchObject({
      sub: 'oauth2|discord|12345',
      name: 'Player One',
      discord_username: 'playerone',
      exp,
    })
  })

  it('strips legacy Auth0 tokens when renewing an older session cookie', async () => {
    const { cookies, store } = createCookies()
    const secret = new TextEncoder().encode('test-session-secret-key-at-least-32-bytes')
    const staleExp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 // 1 day left (< 15d threshold)

    const legacyJwt = await new SignJWT({
      sub: 'oauth2|discord|999',
      name: 'Legacy User',
      access_token: 'x'.repeat(1200),
      id_token: 'y'.repeat(1200),
      refresh_token: 'z'.repeat(800),
      exp: staleExp,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime(staleExp)
      .sign(secret)

    store.set('app_session', legacyJwt)
    expect(store.get('app_session')!.length).toBeGreaterThan(4000)

    const session = await readSessionCookie(cookies)
    expect(session).not.toBeNull()

    await renewSessionCookieIfStale(cookies, session!)

    const renewedRaw = store.get('app_session')!
    expect(renewedRaw.length).toBeLessThan(600)

    const renewed = (await readSessionCookie(cookies)) as Record<string, unknown> | null
    expect(renewed?.sub).toBe('oauth2|discord|999')
    expect(renewed?.name).toBe('Legacy User')
    expect(renewed).not.toHaveProperty('access_token')
    expect(renewed).not.toHaveProperty('id_token')
    expect(renewed).not.toHaveProperty('refresh_token')
  })
})
