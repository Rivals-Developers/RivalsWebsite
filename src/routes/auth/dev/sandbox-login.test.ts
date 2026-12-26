import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dev: true, env: {} as Record<string, string> }))
vi.mock('$app/env', () => ({
  get dev() {
    return state.dev
  },
}))
vi.mock('$env/dynamic/private', () => ({ env: state.env }))
vi.mock('$env/dynamic/public', () => ({ env: {} }))
const dbResult = vi.hoisted(() => ({
  data: { auth0_sub: 'sandbox|1', display_name: 'Ash' } as Record<string, unknown> | null,
  error: null as { message: string } | null,
}))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => dbResult }) }),
    }),
  },
}))

import { actions, load } from './+page.server'

const cookies = { set: vi.fn() }
const signIn = (returnTo?: string) => {
  const form = new FormData()
  form.set('id', 'x')
  if (returnTo !== undefined) form.set('returnTo', returnTo)
  const request = new Request('http://localhost/auth/dev', { method: 'POST', body: form })
  return actions.default({ request, cookies } as never)
}

beforeEach(() => {
  state.dev = true
  Object.assign(state.env, { SANDBOX: 'true', AUTH_SESSION_SECRET: 'test' })
  dbResult.data = { auth0_sub: 'sandbox|1', display_name: 'Ash' }
  dbResult.error = null
})
afterEach(() => cookies.set.mockClear())

describe('sandbox sign-in', () => {
  it('signs in as the profile in the sandbox', async () => {
    await expect(signIn('/admin')).rejects.toMatchObject({ status: 303, location: '/admin' })
    expect(cookies.set.mock.calls.map(([name]) => name)).toEqual(['app_session', 'signed_in'])
  })

  it.each(['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)'])(
    'falls back to / for unsafe returnTo %s',
    async (bad) => {
      await expect(signIn(bad)).rejects.toMatchObject({ status: 303, location: '/' })
    }
  )

  it('surfaces database errors as 500', async () => {
    dbResult.data = null
    dbResult.error = { message: 'connection refused' }
    await expect(signIn()).rejects.toMatchObject({ status: 500 })
    expect(cookies.set).not.toHaveBeenCalled()
  })

  it.each([
    ['a build, even with SANDBOX set', () => (state.dev = false)],
    ['a plain dev server', () => (state.env.SANDBOX = '')],
  ])('does not exist in %s', async (_name, arrange) => {
    arrange()
    await expect(signIn()).rejects.toMatchObject({ status: 404 })
    await expect(
      load({ url: new URL('http://localhost/auth/dev') } as never)
    ).rejects.toMatchObject({ status: 404 })
    expect(cookies.set).not.toHaveBeenCalled()
  })
})
