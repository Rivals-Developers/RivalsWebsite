import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  claimRelink: vi.fn(),
  hasLinked: vi.fn(),
  saveUsername: vi.fn(async () => {}),
  results: [] as Array<{ data: unknown; error: unknown }>,
  ops: [] as string[],
}))
vi.mock('$env/dynamic/public', () => ({ env: { PUBLIC_AUTH0_DOMAIN: 'auth.test' } }))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('#lib/server/auth/session.ts', () => ({
  setSessionCookie: vi.fn(),
  SESSION_TTL_SECONDS: 60,
}))
vi.mock('#lib/server/players/claim-relink.ts', () => ({
  claimRelinkAfterProfileUpdate: h.claimRelink,
}))
vi.mock('#lib/server/players/riot-accounts.ts', () => ({ hasLinkedRiotAccount: h.hasLinked }))
vi.mock('#lib/server/players/discord-names.ts', () => ({ saveLoginUsername: h.saveUsername }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      let op = 'select'
      const query = {
        select: () => query,
        eq: () => query,
        update: () => ((op = 'update'), query),
        insert: () => ((op = 'insert'), query),
        maybeSingle: async () => (h.ops.push(op), h.results.shift()),
      }
      return query
    },
  }),
}))

import { GET } from './+server'

/** Where the login ends up. */
async function login(): Promise<string> {
  const jar: Record<string, string> = {
    auth_state: 'state',
    pkce_verifier: 'verifier',
    auth_return_to: '/scrims',
  }
  try {
    await GET({
      url: new URL('http://localhost/auth/callback?code=code&state=state'),
      cookies: { get: (name: string) => jar[name], delete: () => {} },
    } as unknown as Parameters<typeof GET>[0])
  } catch (thrown) {
    return (thrown as { location: string }).location
  }
  throw new Error('login did not redirect')
}

beforeEach(() => {
  vi.clearAllMocks()
  h.ops.length = 0
  h.results = [{ data: { id: 'p1' }, error: null }]
  h.hasLinked.mockResolvedValue(true)
  h.claimRelink.mockResolvedValue({})
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ sub: 'oauth2|discord|1' }))
  )
})

describe('login callback', () => {
  it('redirects without waiting for stats to be relinked', async () => {
    h.claimRelink.mockReturnValue(new Promise(() => {}))
    expect(await login()).toBe('/scrims')
    expect(h.claimRelink).toHaveBeenCalledExactlyOnceWith('p1')
  })

  it('asks a player with no linked Riot account for one first', async () => {
    h.hasLinked.mockResolvedValue(false)
    expect(await login()).toBe('/account?returnTo=%2Fscrims')
  })

  it('creates a profile on the first login', async () => {
    h.results = [
      { data: null, error: null },
      { data: { id: 'new' }, error: null },
    ]
    await login()
    expect(h.ops).toEqual(['update', 'insert'])
    expect(h.claimRelink).toHaveBeenCalledWith('new')
  })

  it('saves the current Discord username of a returning player', async () => {
    vi.mocked(fetch).mockImplementation(async () =>
      Response.json({ sub: 'oauth2|discord|1', nickname: 'newname' })
    )
    await login()
    expect(h.saveUsername).toHaveBeenCalledExactlyOnceWith('p1', 'newname')
  })

  it('finds the existing profile when refreshing it fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.results = [
      { data: null, error: { message: 'conflict' } },
      { data: { id: 'p1' }, error: null },
    ]
    await login()
    expect(h.ops).toEqual(['update', 'select'])
    expect(h.claimRelink).toHaveBeenCalledWith('p1')
  })
})
