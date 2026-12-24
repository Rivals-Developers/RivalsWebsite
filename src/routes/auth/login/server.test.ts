import { expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/public', () => ({
  env: { PUBLIC_AUTH0_DOMAIN: 'login.rivals.test', PUBLIC_AUTH0_CLIENT_ID: 'client' },
}))
vi.mock('#lib/server/auth/sandbox.ts', () => ({ isSandbox: () => false }))

import { GET } from './+server'

it('sends the visitor to Auth0', async () => {
  const event = {
    url: new URL('https://rivals.test/auth/login?returnTo=/signup'),
    cookies: { set: vi.fn() },
  } as unknown as Parameters<typeof GET>[0]
  const redirected = await Promise.resolve(GET(event)).catch((thrown: unknown) => thrown)

  expect(redirected).toMatchObject({ status: 303 })
  expect(String((redirected as { location: string }).location)).toMatch(
    /^https:\/\/login\.rivals\.test\/authorize\?/
  )
})
