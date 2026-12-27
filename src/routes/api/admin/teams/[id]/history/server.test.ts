import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestHandler } from '@sveltejs/kit'

const h = vi.hoisted(() => {
  type Result = { data: unknown; error: { code?: string } | null }
  const state = {
    reads: {} as Record<string, Result>,
    writeResult: { data: null, error: null } as Result,
    writes: [] as Array<{ table: string; values: unknown; filters: unknown[] }>,
  }
  function from(table: string) {
    let values: unknown
    const filters: unknown[] = []
    const settle = () => {
      if (values === undefined) return state.reads[table] ?? { data: null, error: null }
      state.writes.push({ table, values, filters })
      return state.writeResult
    }
    const api = {
      select: () => api,
      eq: (...args: unknown[]) => (filters.push(args), api),
      in: (...args: unknown[]) => (filters.push(args), api),
      update: (next: unknown) => ((values = next), api),
      maybeSingle: async () => settle(),
      then: (resolve: (r: Result) => unknown) => Promise.resolve(settle()).then(resolve),
    }
    return api
  }
  return {
    state,
    from,
    requireAdmin: vi.fn(),
    logAdminAction: vi.fn(),
    loadTeamLinks: vi.fn(),
    loadContinuesOptions: vi.fn(),
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from: h.from } }))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: h.requireAdmin }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: h.logAdminAction }))
vi.mock('#lib/server/teams/history.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/teams/history.ts')>()),
  loadTeamLinks: h.loadTeamLinks,
  loadContinuesOptions: h.loadContinuesOptions,
}))

import { PATCH, PUT } from './+server'

async function call(handler: RequestHandler, body: unknown): Promise<number> {
  const request = new Request('http://localhost/', { method: 'POST', body: JSON.stringify(body) })
  try {
    const res = await handler({
      locals: { user: null },
      request,
      params: { id: 's5' },
    } as unknown as Parameters<RequestHandler>[0])
    return res.status
  } catch (err) {
    const status = (err as { status?: unknown }).status
    if (typeof status === 'number') return status
    throw err
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.requireAdmin.mockReset().mockResolvedValue({ id: 'admin-1' })
  h.loadTeamLinks.mockResolvedValue([])
  h.loadContinuesOptions.mockResolvedValue([{ value: 's4', label: 'Embers' }])
  h.state.reads = {
    teams: { data: { id: 's5', season_id: 'five', continues_team_id: null }, error: null },
  }
  h.state.writeResult = { data: null, error: null }
  h.state.writes = []
})

describe('linking a team to an earlier season', () => {
  it('links, and unlinks with null', async () => {
    expect(await call(PUT, { continuesTeamId: 's4' })).toBe(200)
    expect(await call(PUT, { continuesTeamId: null })).toBe(200)
    expect(h.state.writes.map((w) => w.values)).toEqual([
      { continues_team_id: 's4' },
      { continues_team_id: null },
    ])
    expect(h.logAdminAction).toHaveBeenCalledTimes(2)
  })

  it.each([[{}], [{ continuesTeamId: 5 }], [{ continuesTeamId: 'other' }]])(
    'refuses %j without writing',
    async (body) => {
      expect(await call(PUT, body)).toBe(400)
      expect(h.state.writes).toEqual([])
    }
  )

  it('refuses a loop', async () => {
    h.loadTeamLinks.mockResolvedValue([{ id: 's4', continues_team_id: 's5' }])
    expect(await call(PUT, { continuesTeamId: 's4' })).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('reports a team that is already continued by another', async () => {
    h.state.writeResult = { data: null, error: { code: '23505' } }
    expect(await call(PUT, { continuesTeamId: 's4' })).toBe(409)
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })
})

describe('hiding a change', () => {
  it("hides one of this team's changes", async () => {
    h.state.writeResult = { data: { id: 7, team_id: 's5', field: 'name' }, error: null }
    expect(await call(PATCH, { changeId: 7, hidden: true })).toBe(200)
    expect(h.state.writes[0]).toMatchObject({
      table: 'team_identity_changes',
      values: { hidden: true },
      filters: [
        ['id', 7],
        ['team_id', ['s5']],
      ],
    })
  })

  it('is a 404 for a change on some other team', async () => {
    expect(await call(PATCH, { changeId: 7, hidden: true })).toBe(404)
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })
})

it.each([
  ['PATCH', PATCH],
  ['PUT', PUT],
])('%s refuses anyone but an admin', async (_name, handler) => {
  h.requireAdmin.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }))
  expect(await call(handler, { changeId: 7, hidden: true, continuesTeamId: null })).toBe(403)
  expect(h.state.writes).toEqual([])
})
