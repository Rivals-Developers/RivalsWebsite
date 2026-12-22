import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ dev: true, env: {} as Record<string, string> }))
vi.mock('$app/environment', () => ({
  get dev() {
    return state.dev
  },
}))
vi.mock('$env/dynamic/private', () => ({ env: state.env }))
vi.mock('$env/dynamic/public', () => ({ env: {} }))
const profile = { auth0_sub: 'sandbox|1', display_name: 'Ash' }
vi.mock('$lib/supabase/admin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: profile }) }) }),
    }),
  },
}))

import { actions, load } from './+page.server'

const cookies = { set: vi.fn() }
const signIn = () => {
  const form = new FormData()
  form.set('id', 'x')
  const request = new Request('http://localhost/auth/dev', { method: 'POST', body: form })
  return actions.default({ request, cookies } as never)
}

beforeEach(() => {
  state.dev = true
  Object.assign(state.env, { SANDBOX: 'true', AUTH_SESSION_SECRET: 'test' })
})
afterEach(() => cookies.set.mockClear())

describe('sandbox sign-in', () => {
  it('signs in as the profile in the sandbox', async () => {
    await expect(signIn()).rejects.toMatchObject({ status: 303, location: '/' })
    expect(cookies.set).toHaveBeenCalledOnce()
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
