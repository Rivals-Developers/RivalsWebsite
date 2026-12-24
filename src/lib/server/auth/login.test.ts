import { expect, it, vi } from 'vitest'
import { GET } from '../../../routes/auth/login/+server'

vi.mock('#lib/auth/pkce.ts', () => ({
  generateCodeVerifier: () => 'verifier',
  generateCodeChallenge: () => 'challenge',
  generateState: () => 'state',
}))
vi.mock('$env/dynamic/public', () => ({
  env: { PUBLIC_AUTH0_DOMAIN: 'auth.test', PUBLIC_AUTH0_CLIENT_ID: 'client' },
}))

function cookieJar() {
  const store = new Map<string, string>()
  return {
    set: (name: string, value: string) => void store.set(name, value),
    get: (name: string) => store.get(name),
    delete: (name: string) => void store.delete(name),
  }
}

async function storedReturnTo(returnTo?: string) {
  const jar = cookieJar()
  const url = new URL('http://site.test/auth/login')
  if (returnTo !== undefined) url.searchParams.set('returnTo', returnTo)
  let thrown: unknown
  try {
    await GET({ url, cookies: jar } as never)
  } catch (err) {
    thrown = err
  }
  expect(thrown).toMatchObject({ status: 303 })
  return jar.get('auth_return_to')
}

it('stores only same-site login return paths', async () => {
  await expect(storedReturnTo('/matches/1?tab=a#b')).resolves.toBe('/matches/1?tab=a#b')
  await expect(storedReturnTo('//evil.com')).resolves.toBe('/')
  await expect(storedReturnTo('/\\evil.com')).resolves.toBe('/')
  await expect(storedReturnTo('/\t/evil.com')).resolves.toBe('/')
  await expect(storedReturnTo(undefined)).resolves.toBe('/')
})
