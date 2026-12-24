import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestHandler } from '@sveltejs/kit'

// Hand-written Supabase fake: reads come from `state.reads` (per table), every
// insert/update/upsert/delete is recorded in `state.writes` instead of run.
const h = vi.hoisted(() => {
  type Result = { data: unknown; error: { code?: string; message?: string } | null }
  type Write = {
    table: string
    op: 'insert' | 'update' | 'upsert' | 'delete'
    values: Record<string, unknown> | undefined
    filters: Array<[string, unknown[]]>
  }
  const state = {
    reads: {} as Record<string, Result>,
    writeResults: {} as Record<string, Result>,
    writes: [] as Write[],
  }
  const ok = (data: unknown = null): Result => ({ data, error: null })

  function query(table: string) {
    let write: { op: Write['op']; values: Record<string, unknown> | undefined } | null = null
    const filters: Array<[string, unknown[]]> = []
    const settle = (): Result => {
      if (!write) return state.reads[table] ?? ok()
      state.writes.push({ table, op: write.op, values: write.values, filters: [...filters] })
      return state.writeResults[table] ?? ok({ id: 'row-1', ...(write.values ?? {}) })
    }
    const api = {
      select: () => api,
      order: () => api,
      limit: () => api,
      eq: (...args: unknown[]) => (filters.push(['eq', args]), api),
      neq: (...args: unknown[]) => (filters.push(['neq', args]), api),
      is: (...args: unknown[]) => (filters.push(['is', args]), api),
      in: (...args: unknown[]) => (filters.push(['in', args]), api),
      insert: (values: Record<string, unknown>) => ((write = { op: 'insert', values }), api),
      update: (values: Record<string, unknown>) => ((write = { op: 'update', values }), api),
      upsert: (values: Record<string, unknown>) => ((write = { op: 'upsert', values }), api),
      delete: () => ((write = { op: 'delete', values: undefined }), api),
      single: () => Promise.resolve(settle()),
      maybeSingle: () => Promise.resolve(settle()),
      then: (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(settle()).then(resolve, reject),
    }
    return api
  }

  return {
    state,
    ok,
    syncSeasonAccoladesSafely: vi.fn(),
    invalidateFinalPlacements: vi.fn(),
    fetchCompetitiveMapRotation: vi.fn(),
    supabase: {
      from: query,
      storage: { from: () => ({ getPublicUrl: (p: string) => ({ data: { publicUrl: p } }) }) },
    },
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: h.supabase }))
vi.mock('#lib/server/accolades/season-sync.ts', () => ({
  syncSeasonAccoladesSafely: h.syncSeasonAccoladesSafely,
}))
vi.mock('#lib/server/seasons/finalPlacementsCache.ts', () => ({
  invalidateFinalPlacements: h.invalidateFinalPlacements,
}))
vi.mock('#lib/server/riot/henrik.ts', () => ({
  fetchCompetitiveMapRotation: h.fetchCompetitiveMapRotation,
  RiotLookupError: class RiotLookupError extends Error {},
}))

import { GET, PATCH, POST } from './+server'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin' }
const ADMIN_USER = { sub: 'auth0|admin' }
const PLAYER_USER = { sub: 'auth0|player' }
const PLAYER_PROFILE = { id: 'player-1', role: 'player' }
const NIL_UUID = '00000000-0000-0000-0000-000000000000'

type Event = Parameters<RequestHandler>[0]

function event(request: Request, user: { sub: string } | null): Event {
  return { locals: { user }, request, params: {}, url: new URL(request.url) } as unknown as Event
}

function jsonRequest(method: string, body: unknown): Request {
  return new Request('http://localhost/api/admin/seasons', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Status of a handler call, whether it throws an HttpError or returns a Response. */
async function statusOf(run: () => Response | Promise<Response>): Promise<number> {
  try {
    return (await run()).status
  } catch (err) {
    const status = (err as { status?: unknown }).status
    if (typeof status === 'number') return status
    throw err
  }
}

function writesTo(table: string) {
  return h.state.writes.filter((w) => w.table === table)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.state.reads = { profiles: h.ok(ADMIN_PROFILE), seasons: h.ok({ metadata: {} }) }
  h.state.writeResults = {}
  h.state.writes = []
  h.fetchCompetitiveMapRotation.mockResolvedValue(['Ascent', 'Bind'])
})

describe('admin seasons API: refuses non-admin callers and writes nothing', () => {
  const endpoints: Array<[string, RequestHandler, () => Request]> = [
    ['GET', GET, () => new Request('http://localhost/api/admin/seasons')],
    ['POST', POST, () => jsonRequest('POST', { code: 'S4', name: 'Season 4' })],
    [
      'PATCH',
      PATCH,
      () => jsonRequest('PATCH', { id: 's-1', code: 'S4', name: 'Season 4', isActive: true }),
    ],
  ]
  const callers: Array<[string, { sub: string } | null, () => void, number]> = [
    ['anonymous', null, () => {}, 401],
    ['a player', PLAYER_USER, () => (h.state.reads.profiles = h.ok(PLAYER_PROFILE)), 403],
    ['an account with no profile', ADMIN_USER, () => (h.state.reads.profiles = h.ok(null)), 403],
  ]

  for (const [method, handler, makeRequest] of endpoints) {
    for (const [who, user, setup, status] of callers) {
      it(`${method} refuses ${who} with ${status}`, async () => {
        setup()
        const code = await statusOf(() => handler(event(makeRequest(), user)))

        expect(code).toBe(status)
        expect(h.state.writes).toEqual([])
        expect(h.syncSeasonAccoladesSafely).not.toHaveBeenCalled()
        expect(h.fetchCompetitiveMapRotation).not.toHaveBeenCalled()
      })
    }
  }
})

describe('admin seasons API: POST creates a season', () => {
  it('rejects a missing code before inserting', async () => {
    const status = await statusOf(() =>
      POST(event(jsonRequest('POST', { name: 'Season 4' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects a blank name before inserting', async () => {
    const status = await statusOf(() =>
      POST(event(jsonRequest('POST', { code: 'S4', name: '   ' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('maps a duplicate code to 409', async () => {
    h.state.writeResults.seasons = { data: null, error: { code: '23505' } }

    const status = await statusOf(() =>
      POST(event(jsonRequest('POST', { code: 'S4', name: 'Season 4' }), ADMIN_USER))
    )

    expect(status).toBe(409)
  })

  it('inserts an inactive season with trimmed fields and empty metadata, touching no other season', async () => {
    const res = await POST(
      event(
        jsonRequest('POST', {
          code: ' S4 ',
          name: 'Season 4',
          startsOn: '2026-01-05',
          endsOn: '  ',
          isActive: false,
          kind: 'external',
        }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    expect(h.state.writes).toHaveLength(1)
    expect(h.state.writes[0].values).toEqual({
      code: 'S4',
      name: 'Season 4',
      kind: 'external',
      starts_on: '2026-01-05',
      ends_on: null,
      is_active: false,
      metadata: {},
    })
  })

  it('treats an unknown kind as a rivals event', async () => {
    await POST(
      event(jsonRequest('POST', { code: 'S4', name: 'Season 4', kind: 'sponsored' }), ADMIN_USER)
    )

    expect(writesTo('seasons')[0].values).toMatchObject({ kind: 'rivals' })
  })

  it('creating an active season deactivates every other season first', async () => {
    await POST(
      event(jsonRequest('POST', { code: 'S4', name: 'Season 4', isActive: true }), ADMIN_USER)
    )

    const [deactivate, insert] = h.state.writes
    expect(deactivate.op).toBe('update')
    expect(deactivate.values).toEqual({ is_active: false })
    expect(deactivate.filters).toContainEqual(['neq', ['id', NIL_UUID]])
    expect(insert.op).toBe('insert')
    expect(insert.values).toMatchObject({ code: 'S4', is_active: true })
  })
})

describe('admin seasons API: PATCH updates a season', () => {
  it('rejects a body with no season id before writing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(jsonRequest('PATCH', { code: 'S4', name: 'Season 4', isActive: true }), ADMIN_USER)
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects a blank code or name before writing', async () => {
    const noCode = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { id: 's-2', code: ' ', name: 'Season 4' }), ADMIN_USER))
    )
    const noName = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { id: 's-2', code: 'S4', name: '' }), ADMIN_USER))
    )

    expect(noCode).toBe(400)
    expect(noName).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('activating a season first deactivates every other season, then updates the target', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', { id: 's-2', code: 'S4', name: 'Season 4', isActive: true }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [deactivate, target] = h.state.writes
    expect(deactivate.values).toEqual({ is_active: false })
    expect(deactivate.filters).toContainEqual(['neq', ['id', 's-2']])
    expect(target.values).toMatchObject({ code: 'S4', name: 'Season 4', is_active: true })
    expect(target.filters).toContainEqual(['eq', ['id', 's-2']])
  })

  it('taking signups moves them off every other season', async () => {
    await PATCH(
      event(
        jsonRequest('PATCH', { id: 's-2', code: 'S4', name: 'Season 4', signupsOpen: true }),
        ADMIN_USER
      )
    )

    const [closeOthers, target] = h.state.writes
    expect(closeOthers.values).toEqual({ signups_open: false })
    expect(closeOthers.filters).toContainEqual(['neq', ['id', 's-2']])
    expect(target.values).toMatchObject({ signups_open: true })
  })

  it('a partial save leaves results and kind untouched and does not resync accolades', async () => {
    await PATCH(event(jsonRequest('PATCH', { id: 's-2', code: 'S4', name: 'Renamed' }), ADMIN_USER))

    const [update] = h.state.writes
    for (const column of [
      'kind',
      'summary',
      'winner_team_id',
      'runner_up_team_id',
      'third_place_team_id',
      'mvp_profile_id',
      'final_leaderboard_batch_id',
      'metadata',
    ]) {
      expect(update.values).not.toHaveProperty(column)
    }
    expect(h.syncSeasonAccoladesSafely).not.toHaveBeenCalled()
    expect(h.invalidateFinalPlacements).toHaveBeenCalled()
  })

  it('sending results writes them, blanks an empty summary to null, and resyncs accolades for this season', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', {
          id: 's-2',
          code: 'S4',
          name: 'Season 4',
          summary: '   ',
          winnerTeamId: 't-1',
          runnerUpTeamId: 't-2',
        }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [update] = h.state.writes
    expect(update.values).toMatchObject({
      summary: null,
      winner_team_id: 't-1',
      runner_up_team_id: 't-2',
    })
    expect(h.syncSeasonAccoladesSafely).toHaveBeenCalledWith({ seasonIds: ['s-2'] })
  })

  it('a non-http winning-moment clip is refused with 400 and writes nothing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', {
            id: 's-2',
            code: 'S4',
            name: 'Season 4',
            championClipUrl: 'javascript:alert(1)',
          }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  // KNOWN BUG (it.fails): the clip check runs after the active/signups flags have
  // already been written, so a refused save can still demote the live season. When
  // the handler validates first, this test starts failing: drop the `.fails`.
  it.fails('a refused clip must not demote the currently active season', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', {
            id: 's-2',
            code: 'S4',
            name: 'Season 4',
            isActive: true,
            championClipUrl: 'javascript:alert(1)',
          }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('switching to the competitive rotation loads it and keeps the other metadata keys', async () => {
    h.state.reads.seasons = h.ok({ metadata: { mvp_name: 'Old MVP', custom_key: 'kept' } })

    const res = await PATCH(
      event(
        jsonRequest('PATCH', {
          id: 's-2',
          code: 'S4',
          name: 'Season 4',
          mapPoolMode: 'competitive',
          mapPool: ['Haven'],
        }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    expect(h.fetchCompetitiveMapRotation).toHaveBeenCalledTimes(1)
    const [update] = h.state.writes
    expect(update.values?.metadata).toEqual({
      custom_key: 'kept',
      mvp_name: 'Old MVP',
      map_pool_mode: 'competitive',
      map_pool: ['Ascent', 'Bind'],
      map_pool_retired: [],
    })
  })

  it('switching to the competitive rotation fails with 502 when Riot is down, and writes nothing', async () => {
    h.state.reads.seasons = h.ok({ metadata: { map_pool_mode: 'custom', map_pool: ['Haven'] } })
    h.fetchCompetitiveMapRotation.mockRejectedValue(new Error('riot down'))

    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', {
            id: 's-2',
            code: 'S4',
            name: 'Season 4',
            mapPoolMode: 'competitive',
          }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(502)
    expect(h.state.writes).toEqual([])
  })

  it('a custom pool is written sanitised: trimmed and de-duplicated', async () => {
    await PATCH(
      event(
        jsonRequest('PATCH', {
          id: 's-2',
          code: 'S4',
          name: 'Season 4',
          mapPoolMode: 'custom',
          mapPool: [' Haven ', 'Haven', 'Bind', ''],
        }),
        ADMIN_USER
      )
    )

    expect(h.fetchCompetitiveMapRotation).not.toHaveBeenCalled()
    expect(h.state.writes[0].values?.metadata).toMatchObject({
      map_pool_mode: 'custom',
      map_pool: ['Haven', 'Bind'],
    })
  })
})
