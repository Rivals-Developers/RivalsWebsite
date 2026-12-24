import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RequestHandler } from '@sveltejs/kit'

// Hand-written Supabase fake: reads come from `state.reads` (per table, or a
// function of the filters applied), every insert/update/upsert/delete is
// recorded in `state.writes` instead of run.
const h = vi.hoisted(() => {
  type Result = { data: unknown; error: { code?: string; message?: string } | null }
  type Filters = Array<[string, unknown[]]>
  type Reader = Result | ((filters: Filters) => Result)
  type Write = {
    table: string
    op: 'insert' | 'update' | 'upsert' | 'delete'
    values: Record<string, unknown> | undefined
    filters: Filters
  }
  const state = {
    reads: {} as Record<string, Reader>,
    writeResults: {} as Record<string, Result>,
    writes: [] as Write[],
    removed: [] as string[],
  }
  const ok = (data: unknown = null): Result => ({ data, error: null })

  function query(table: string) {
    let write: { op: Write['op']; values: Record<string, unknown> | undefined } | null = null
    const filters: Filters = []
    const settle = (): Result => {
      if (!write) {
        const reader = state.reads[table] ?? ok()
        return typeof reader === 'function' ? reader(filters) : reader
      }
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
      or: (...args: unknown[]) => (filters.push(['or', args]), api),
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
    createNotification: vi.fn(),
    uploadLogo: vi.fn(),
    lookupPlayer: vi.fn(),
    syncSeasonAccolades: vi.fn(),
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
vi.mock('#lib/server/players/directory.ts', () => ({ lookupPlayer: h.lookupPlayer }))
vi.mock('#lib/server/notifications/index.ts', () => ({ createNotification: h.createNotification }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: h.logAdminAction }))
vi.mock('#lib/server/accolades/season-sync.ts', () => ({
  syncSeasonAccolades: h.syncSeasonAccolades,
}))

import { DELETE, GET, PATCH, POST, PUT } from './+server'

const ADMIN_PROFILE = { id: 'admin-1', role: 'admin' }
const ADMIN_USER = { sub: 'auth0|admin' }
const PLAYER_USER = { sub: 'auth0|player' }
const PLAYER_PROFILE = { id: 'player-1', role: 'player' }

// The profiles table serves two purposes here: the caller's own row (matched on
// auth0_sub) and the player lookup inside `assign`. Route them separately.
let callerProfile = h.ok(ADMIN_PROFILE)
let playerLookup = h.ok(null)
const isCallerLookup = (filters: Array<[string, unknown[]]>) =>
  filters.some(([method, args]) => method === 'eq' && args[0] === 'auth0_sub')

type Event = Parameters<RequestHandler>[0]

function event(request: Request, user: { sub: string } | null): Event {
  return { locals: { user }, request, params: {}, url: new URL(request.url) } as unknown as Event
}

function formRequest(method: string, fields: Record<string, string | File>): Request {
  const body = new FormData()
  for (const [key, value] of Object.entries(fields)) body.append(key, value)
  return new Request('http://localhost/api/admin/accolades', { method, body })
}

function jsonRequest(method: string, body: unknown): Request {
  return new Request('http://localhost/api/admin/accolades', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function image(): File {
  return new File(['png'], 'badge.png', { type: 'image/png' })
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
  callerProfile = h.ok(ADMIN_PROFILE)
  playerLookup = h.ok(null)
  h.state.reads = {
    profiles: (filters) => (isCallerLookup(filters) ? callerProfile : playerLookup),
    accolades: h.ok({ id: 'acc-1', name: 'MVP', logo_path: null }),
  }
  h.state.writeResults = {}
  h.state.writes = []
  h.state.removed = []
  h.uploadLogo.mockResolvedValue('accolades/badge.png')
  h.lookupPlayer.mockResolvedValue(null)
  h.syncSeasonAccolades.mockResolvedValue({ added: [{}, {}], removed: 1, unmatched: [] })
})

describe('admin accolades API: refuses non-admin callers and writes nothing', () => {
  const endpoints: Array<[string, RequestHandler, () => Request]> = [
    ['GET', GET, () => new Request('http://localhost/api/admin/accolades')],
    ['POST', POST, () => formRequest('POST', { name: 'MVP', logo: image(), icon_key: 'star' })],
    [
      'PATCH',
      PATCH,
      () => jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'rename', name: 'Best' }),
    ],
    ['PUT', PUT, () => formRequest('PUT', { accoladeId: 'acc-1', logo: image() })],
    ['DELETE', DELETE, () => jsonRequest('DELETE', { accoladeId: 'acc-1' })],
  ]
  const callers: Array<[string, { sub: string } | null, () => void, number]> = [
    ['anonymous', null, () => {}, 401],
    ['a player', PLAYER_USER, () => (callerProfile = h.ok(PLAYER_PROFILE)), 403],
    ['an account with no profile', ADMIN_USER, () => (callerProfile = h.ok(null)), 403],
  ]

  for (const [method, handler, makeRequest] of endpoints) {
    for (const [who, user, setup, status] of callers) {
      it(`${method} refuses ${who} with ${status}`, async () => {
        setup()
        const code = await statusOf(() => handler(event(makeRequest(), user)))

        expect(code).toBe(status)
        expect(h.state.writes).toEqual([])
        expect(h.state.removed).toEqual([])
        expect(h.uploadLogo).not.toHaveBeenCalled()
        expect(h.logAdminAction).not.toHaveBeenCalled()
      })
    }
  }
})

describe('admin accolades API: POST creates an accolade', () => {
  it('rejects a missing name with 400 before uploading or inserting', async () => {
    const res = await POST(event(formRequest('POST', { name: '  ', logo: image() }), ADMIN_USER))

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ success: false })
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('rejects a name longer than 64 characters before uploading or inserting', async () => {
    const res = await POST(
      event(formRequest('POST', { name: 'x'.repeat(65), logo: image() }), ADMIN_USER)
    )

    expect(res.status).toBe(400)
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('removes the uploaded logo when the insert fails', async () => {
    h.state.writeResults.accolades = { data: null, error: { code: 'XX000' } }

    const res = await POST(event(formRequest('POST', { name: 'MVP', logo: image() }), ADMIN_USER))

    expect(res.status).toBe(500)
    expect(h.state.removed).toEqual(['accolades/badge.png'])
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })

  it('inserts the row with its logo path and icon, then logs the create', async () => {
    const res = await POST(
      event(formRequest('POST', { name: ' MVP ', logo: image(), icon_key: 'star' }), ADMIN_USER)
    )

    expect(res.status).toBe(200)
    expect(h.uploadLogo).toHaveBeenCalledWith('accolades', expect.any(File))
    const [insert] = writesTo('accolades')
    expect(insert.values).toEqual({
      name: 'MVP',
      logo_path: 'accolades/badge.png',
      icon_key: 'star',
    })
    expect(await res.json()).toMatchObject({
      success: true,
      accolade: { name: 'MVP', logo_url: 'https://cdn.test/accolades/badge.png', assignments: [] },
    })
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'accolade_created', adminProfileId: 'admin-1' })
    )
  })
})

describe('admin accolades API: PATCH validates before writing', () => {
  it('rejects an action other than the known ones, even with an id', async () => {
    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'nuke' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects a per-accolade action with no accolade id', async () => {
    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { action: 'rename', name: 'Best' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('rejects a blank rename before writing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'rename', name: '   ' }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('assign with no player name writes nothing', async () => {
    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'assign' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
    expect(h.createNotification).not.toHaveBeenCalled()
  })

  it('assign to a name with no matching profile returns 404 and writes nothing', async () => {
    const status = await statusOf(() =>
      PATCH(
        event(
          jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'assign', playerName: 'Ghost' }),
          ADMIN_USER
        )
      )
    )

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
    expect(h.createNotification).not.toHaveBeenCalled()
  })

  it('unassign with no assignment id deletes nothing', async () => {
    const status = await statusOf(() =>
      PATCH(event(jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'unassign' }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })
})

describe('admin accolades API: PATCH actions', () => {
  it('set_icon_key stores the trimmed key, and a blank one clears it', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', {
          accoladeId: 'acc-1',
          action: 'set_icon_key',
          icon_key: '  trophy ',
        }),
        ADMIN_USER
      )
    )
    expect(await res.json()).toEqual({ success: true, icon_key: 'trophy' })

    await PATCH(
      event(
        jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'set_icon_key', icon_key: '   ' }),
        ADMIN_USER
      )
    )

    const updates = writesTo('accolades')
    expect(updates.map((u) => u.values?.icon_key)).toEqual(['trophy', null])
    expect(updates[0].filters).toContainEqual(['eq', ['id', 'acc-1']])
  })

  it('rename writes the new name onto the accolade row', async () => {
    const res = await PATCH(
      event(
        jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'rename', name: 'Best Player' }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [update] = writesTo('accolades')
    expect(update.values).toMatchObject({ name: 'Best Player' })
    expect(update.filters).toContainEqual(['eq', ['id', 'acc-1']])
  })

  it('assign resolves the player, inserts the assignment and notifies them', async () => {
    playerLookup = h.ok({ id: 'player-2', display_name: 'Penguinz' })

    const res = await PATCH(
      event(
        jsonRequest('PATCH', {
          accoladeId: 'acc-1',
          action: 'assign',
          playerName: 'penguinz',
          context: 'Season 3 winner',
        }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [insert] = writesTo('accolade_assignments')
    expect(insert.values).toEqual({
      accolade_id: 'acc-1',
      profile_id: 'player-2',
      context: 'Season 3 winner',
    })
    expect(await res.json()).toMatchObject({
      success: true,
      assignment: { profile_id: 'player-2', display_name: 'Penguinz', context: 'Season 3 winner' },
    })
    expect(h.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientProfileId: 'player-2',
        type: 'accolade_awarded',
        body: 'Season 3 winner',
      })
    )
  })

  it('unassigning an automatic award remembers the dismissal so the sync will not return it', async () => {
    h.state.reads.accolade_assignments = h.ok({
      accolade_id: 'acc-1',
      profile_id: 'player-2',
      season_id: 'season-1',
      source: 'auto',
    })

    const res = await PATCH(
      event(
        jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'unassign', assignmentId: 'asg-1' }),
        ADMIN_USER
      )
    )

    expect(res.status).toBe(200)
    const [dismissal] = writesTo('accolade_auto_dismissals')
    expect(dismissal.op).toBe('upsert')
    expect(dismissal.values).toEqual({
      accolade_id: 'acc-1',
      profile_id: 'player-2',
      season_id: 'season-1',
      dismissed_by: 'admin-1',
    })
    const [removal] = writesTo('accolade_assignments')
    expect(removal.op).toBe('delete')
    expect(removal.filters).toContainEqual(['eq', ['id', 'asg-1']])
  })

  it('unassigning a manual award deletes it without a dismissal', async () => {
    h.state.reads.accolade_assignments = h.ok({
      accolade_id: 'acc-1',
      profile_id: 'player-2',
      season_id: null,
      source: 'manual',
    })

    await PATCH(
      event(
        jsonRequest('PATCH', { accoladeId: 'acc-1', action: 'unassign', assignmentId: 'asg-1' }),
        ADMIN_USER
      )
    )

    expect(writesTo('accolade_auto_dismissals')).toEqual([])
    expect(writesTo('accolade_assignments').map((w) => w.op)).toEqual(['delete'])
  })

  it('sync_seasons runs without an accolade id and reports what changed', async () => {
    const res = await PATCH(event(jsonRequest('PATCH', { action: 'sync_seasons' }), ADMIN_USER))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true, added: 2, removed: 1, unmatched: [] })
    expect(h.syncSeasonAccolades).toHaveBeenCalledTimes(1)
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'accolades_season_sync' })
    )
  })
})

describe('admin accolades API: PUT replaces a logo', () => {
  it('rejects a missing accolade id before touching storage', async () => {
    const status = await statusOf(() =>
      PUT(event(formRequest('PUT', { logo: image() }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.removed).toEqual([])
    expect(h.uploadLogo).not.toHaveBeenCalled()
  })

  it('returns 404 for an unknown accolade and leaves storage alone', async () => {
    h.state.reads.accolades = h.ok(null)

    const status = await statusOf(() =>
      PUT(event(formRequest('PUT', { accoladeId: 'acc-1', logo: image() }), ADMIN_USER))
    )

    expect(status).toBe(404)
    expect(h.state.removed).toEqual([])
    expect(h.uploadLogo).not.toHaveBeenCalled()
  })

  it('rejects a non-image file before removing the old logo', async () => {
    h.state.reads.accolades = h.ok({ id: 'acc-1', logo_path: 'accolades/old.png' })
    const notAnImage = new File(['x'], 'notes.txt', { type: 'text/plain' })

    const status = await statusOf(() =>
      PUT(event(formRequest('PUT', { accoladeId: 'acc-1', logo: notAnImage }), ADMIN_USER))
    )

    expect(status).toBe(400)
    expect(h.state.removed).toEqual([])
    expect(h.uploadLogo).not.toHaveBeenCalled()
    expect(h.state.writes).toEqual([])
  })

  it('removes the old logo, uploads the new one and points the row at it', async () => {
    h.state.reads.accolades = h.ok({ id: 'acc-1', logo_path: 'accolades/old.png' })

    const res = await PUT(
      event(formRequest('PUT', { accoladeId: 'acc-1', logo: image() }), ADMIN_USER)
    )

    expect(res.status).toBe(200)
    expect(h.state.removed).toEqual(['accolades/old.png'])
    expect(await res.json()).toEqual({
      success: true,
      logo_url: 'https://cdn.test/accolades/badge.png',
    })
    const [update] = writesTo('accolades')
    expect(update.values).toMatchObject({ logo_path: 'accolades/badge.png' })
    expect(update.filters).toContainEqual(['eq', ['id', 'acc-1']])
  })
})

describe('admin accolades API: DELETE removes an accolade', () => {
  it('rejects a missing accolade id before deleting', async () => {
    const status = await statusOf(() => DELETE(event(jsonRequest('DELETE', {}), ADMIN_USER)))

    expect(status).toBe(400)
    expect(h.state.writes).toEqual([])
  })

  it('returns 404 for an unknown accolade and deletes nothing', async () => {
    h.state.reads.accolades = h.ok(null)

    const status = await statusOf(() =>
      DELETE(event(jsonRequest('DELETE', { accoladeId: 'acc-1' }), ADMIN_USER))
    )

    expect(status).toBe(404)
    expect(h.state.writes).toEqual([])
    expect(h.state.removed).toEqual([])
  })

  it('removes the logo, deletes the row and logs the name it had', async () => {
    h.state.reads.accolades = h.ok({ id: 'acc-1', name: 'MVP', logo_path: 'accolades/old.png' })

    const res = await DELETE(event(jsonRequest('DELETE', { accoladeId: 'acc-1' }), ADMIN_USER))

    expect(res.status).toBe(200)
    expect(h.state.removed).toEqual(['accolades/old.png'])
    const [removal] = writesTo('accolades')
    expect(removal.op).toBe('delete')
    expect(removal.filters).toContainEqual(['eq', ['id', 'acc-1']])
    expect(h.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'accolade_deleted', details: { name: 'MVP' } })
    )
  })
})
