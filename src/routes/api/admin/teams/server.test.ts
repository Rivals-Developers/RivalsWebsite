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
    removed: [] as string[],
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
      ilike: (...args: unknown[]) => (filters.push(['ilike', args]), api),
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
    logAdminAction: vi.fn(),
    uploadLogo: vi.fn(),
    inBackground: vi.fn(),
    postTeamLogo: vi.fn(),
    resolveTargetSeasonId: vi.fn(),
    supabase: {
      from: query,
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            state.removed.push(...paths)
            return { data: null, error: null }
          },
          getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
        }),
      },
    },
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: h.supabase }))
vi.mock('#lib/server/logo-upload.ts', () => ({ uploadLogo: h.uploadLogo }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: h.logAdminAction }))
vi.mock('#lib/server/discord/announce.ts', () => ({
  inBackground: h.inBackground,
  postTeamLogo: h.postTeamLogo,
}))
vi.mock('#lib/server/seasons/resolve.ts', () => ({
  resolveTargetSeasonId: h.resolveTargetSeasonId,
}))

import { GET, PATCH, POST } from './+server'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin' }
const ADMIN_USER = { sub: 'auth0|admin' }
const PLAYER_USER = { sub: 'auth0|player' }
const PLAYER_PROFILE = { id: 'player-1', role: 'player' }

type Event = Parameters<RequestHandler>[0]

function event(request: Request, user: { sub: string } | null): Event {
  return { locals: { user }, request, params: {}, url: new URL(request.url) } as unknown as Event
}

function formRequest(fields: Record<string, string | File>): Request {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) body.append(key, value)
  return new Request('http://localhost/api/admin/teams', { method: 'POST', body })
}

function jsonRequest(method: string, body: unknown): Request {
  return new Request('http://localhost/api/admin/teams', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function logo(): File {
  return new File(['png'], 'logo.png', { type: 'image/png' })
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
  h.state.reads = {
    profiles: h.ok(ADMIN_PROFILE),
    teams: h.ok({ id: 't-1', approval_status: 'pending' }),
  }
  h.state.writeResults = {}
  h.state.writes = []
  h.state.removed = []
  h.uploadLogo.mockResolvedValue('logos/admin/ember.png')
  h.resolveTargetSeasonId.mockResolvedValue('season-active')
})

describe('admin teams API: refuses non-admin callers and writes nothing', () => {
  const endpoints: Array<[string, RequestHandler, () => Request]> = [
    ['GET', GET, () => new Request('http://localhost/api/admin/teams')],
    ['POST', POST, () => formRequest({ name: 'Ember', tag: 'EMB', logo: logo() })],
    ['PATCH', PATCH, () => jsonRequest('PATCH', { teamId: 't-1', action: 'approve', tag: 'EMB' })],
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
        expect(h.logAdminAction).not.toHaveBeenCalled()
        expect(h.uploadLogo).not.toHaveBeenCalled()
      })
    }
  }
})

describe('admin teams API: POST validates before writing', () => {
  it('rejects a name outside 2-48 characters before uploading or inserting', async () => {
    const res = await POST(event(formRequest({ name: 'E', tag: 'EMB', logo: logo() }), ADMIN_USER))

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ success: false })
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('rejects a tag that is not 2-4 letters or digits', async () => {
    const res = await POST(
      event(formRequest({ name: 'Ember', tag: 'E-M', logo: logo() }), ADMIN_USER)
    )

    expect(res.status).toBe(400)
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('rejects a request with no logo file before uploading', async () => {
    const res = await POST(event(formRequest({ name: 'Ember', tag: 'EMB' }), ADMIN_USER))

    expect(res.status).toBe(400)
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('maps a duplicate team to 409 and removes the logo it just uploaded', async () => {
    h.state.writeResults.teams = { data: null, error: { code: '23505' } }

    const res = await POST(
      event(formRequest({ name: 'Ember', tag: 'EMB', logo: logo() }), ADMIN_USER)
    )

    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ success: false })
    expect(h.state.removed).toEqual(['logos/admin/ember.png'])
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })

  it('inserts an approved team with an upper-case tag, the target season and the admin as approver', async () => {
    const res = await POST(
      event(formRequest({ name: 'Ember', tag: 'emb', logo: logo() }), ADMIN_USER)
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ success: true })
    const [insert] = writesTo('teams')
    expect(insert.op).toBe('insert')
    expect(insert.values).toMatchObject({
      name: 'Ember',
      tag: 'EMB',
      logo_path: 'logos/admin/ember.png',
      approval_status: 'approved',
      status: 'active',
      season_id: 'season-active',
      submitted_by_profile_id: 'admin-1',
      approved_by_profile_id: 'admin-1',
    })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_created', adminProfileId: 'admin-1' })
    )
  })
})

describe('admin teams API: PATCH moderation', () => {
  it('rejects an unknown action before any write', async () => {
    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { teamId: 't-1', action: 'delete' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 404 for an unknown team and writes nothing', async () => {
    h.state.reads.teams = h.ok(null)

    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { teamId: 'missing', action: 'reject' }), ADMIN_USER))
    )

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
  })

  it('rejects an approval with a tag outside 2-4 characters before writing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', { teamId: 't-1', action: 'approve', tag: 'TOOLONG' }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects an approval whose moderated name is too short before writing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', { teamId: 't-1', action: 'approve', tag: 'EMB', name: 'x' }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('reject sets the status and leaves the team name and tag alone', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', { teamId: 't-1', action: 'reject', notes: 'Duplicate' }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [update] = writesTo('teams')
    expect(update.op).toBe('update')
    expect(update.values).toMatchObject({
      approval_status: 'rejected',
      approval_notes: 'Duplicate',
    })
    expect(update.values).not.toHaveProperty('name')
    expect(update.values).not.toHaveProperty('tag')
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'team_rejected' })
    )
  })

  it('approve writes the moderated name and an upper-case tag onto the team row', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', { teamId: 't-1', action: 'approve', name: 'Ember Co', tag: 'emb' }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [update] = writesTo('teams')
    expect(update.values).toMatchObject({
      approval_status: 'approved',
      name: 'Ember Co',
      tag: 'EMB',
      approved_by_profile_id: 'admin-1',
    })
    expect(update.filters).toContainEqual(['eq', ['id', 't-1']])
  })

  it('approve turns accepted invites into player memberships, without duplicating existing ones', async () => {
    h.state.reads.team_invites = h.ok([{ invited_profile_id: 'player-9' }])
    h.state.reads.team_memberships = h.ok(null)

    await PATCH(
      event(jsonRequest('PATCH', { teamId: 't-1', action: 'approve', tag: 'EMB' }), ADMIN_USER)
    )

    const inserts = writesTo('team_memberships')
    expect(inserts).toHaveLength(1)
    expect(inserts[0].values).toEqual({
      team_id: 't-1',
      profile_id: 'player-9',
      role: 'player',
      is_active: true,
    })
  })
})
