import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { profileRoleCache } from '#lib/server/cache.ts'
import { GET as demoGet, POST as demoPost } from '../../../routes/api/matches/demo/veto/+server'
import { GET as liveGet, POST as livePost } from '../../../routes/api/matches/[id]/veto/+server'

const { from, environment } = vi.hoisted(() => ({ from: vi.fn(), environment: { dev: true } }))
vi.mock('$app/env', () => environment)
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from } }))

function event(body?: string, user = true): Parameters<typeof livePost>[0] {
  return {
    request: new Request(
      'http://localhost/api/matches/match/veto',
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-demo-viewer': 'demo-a' },
            body,
          }
    ),
    locals: { user: user ? { sub: 'player' } : null },
    params: { id: 'match' },
  } as Parameters<typeof livePost>[0]
}

function query(data: unknown, error: { code: string } | null = null) {
  const result = { data, error }
  from.mockReturnValueOnce({
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue(result),
    single: vi.fn().mockResolvedValue(result),
    maybeSingle: vi.fn(() =>
      Object.assign(Promise.resolve(result), { overrideTypes: () => Promise.resolve(result) })
    ),
  })
}

function rejects(status: number, message: string) {
  return { status, body: { message } }
}

beforeEach(() => {
  from.mockReset()
  profileRoleCache.clear()
})
afterEach(() => {
  environment.dev = true
})

describe('demo veto endpoint', () => {
  const post = (body: string) => demoPost(event(body) as unknown as Parameters<typeof demoPost>[0])
  const get = () => demoGet(event() as unknown as Parameters<typeof demoGet>[0])

  it('accepts demo IDs and returns a no-store snapshot', async () => {
    const before = await get()
    const { revision } = await before.json()
    const response = await post(
      JSON.stringify({ revision, op: 'ready', teamId: 'demo-a', ready: true })
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({
      revision: revision + 1,
      veto: { prep: { ready: ['demo-a'] } },
    })
  })

  it('rejects invalid JSON and stale revisions', async () => {
    await expect(post('{')).rejects.toMatchObject(rejects(400, 'Invalid veto command.'))
    const before = await get()
    const { revision } = await before.json()
    await expect(
      post(JSON.stringify({ revision: revision + 1, op: 'flip' }))
    ).rejects.toMatchObject(
      rejects(409, 'The veto changed. Review the current step and try again.')
    )
  })

  it('returns 403 when a demo team tries to force the flip', async () => {
    const response = await get()
    const { revision } = await response.json()
    await expect(post(JSON.stringify({ revision, op: 'flip' }))).rejects.toMatchObject(
      rejects(403, 'Only admins can flip the coin without a ready check.')
    )
  })

  it('returns 404 outside development before parsing a request', async () => {
    environment.dev = false
    expect(get).toThrow(expect.objectContaining({ status: 404 }))
    await expect(post('{')).rejects.toMatchObject({ status: 404 })
  })
})

describe('live veto endpoint', () => {
  const match = {
    id: 'match',
    approval_status: 'approved',
    status: 'scheduled',
    team_a_id: 'a',
    team_b_id: 'b',
    veto_revision: 4,
    veto_run: null,
    veto_prep: {},
    metadata: { map_vetoes: ['A bans Haven'] },
  }
  const flip = JSON.stringify({ revision: 3, op: 'flip' })

  it('returns the public wire snapshot without internal read fields', async () => {
    query(match)
    const response = await liveGet(event())
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('{"revision":4,"veto":null}')
  })

  it.each([
    [404, 'Match not found', null],
    [500, 'Failed to load the match veto', { code: 'other' }],
    [503, 'The live veto is unavailable', { code: '42703' }],
  ] as const)('returns %i for an unavailable match read', async (status, message, dbError) => {
    query(null, dbError)
    await expect(liveGet(event())).rejects.toMatchObject(rejects(status, message))
  })

  it('checks authentication before parsing commands', async () => {
    await expect(livePost(event('{', false))).rejects.toMatchObject(
      rejects(401, 'You must be logged in')
    )
    expect(from).not.toHaveBeenCalled()
  })

  it('rejects a demo team ID on the live route', async () => {
    query({ id: 'player', role: 'admin' })
    const body = JSON.stringify({ revision: 4, op: 'ready', teamId: 'demo-a', ready: true })
    await expect(livePost(event(body))).rejects.toMatchObject(rejects(400, 'Invalid veto command.'))
    expect(from).toHaveBeenCalledTimes(1)
  })

  it('rejects a non-captain before checking the revision', async () => {
    query({ id: 'player', role: 'user' })
    query(match)
    query([])
    await expect(livePost(event(flip))).rejects.toMatchObject(
      rejects(403, "Only a captain or stand-in of one of this match's teams can veto.")
    )
  })

  it('preserves the live revision conflict', async () => {
    query({ id: 'player', role: 'admin' })
    query(match)
    query([])
    await expect(livePost(event(flip))).rejects.toMatchObject(
      rejects(409, 'The veto changed. Review the current step and try again.')
    )
  })
})
