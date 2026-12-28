import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A table-backed Supabase fake: filters really filter, and every write is logged
// so a test can assert that a refused move wrote nothing.
const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>
  type Write = { table: string; op: 'insert' | 'update'; values: Row; ids: unknown[] }
  const state = {
    tables: {} as Record<string, Row[]>,
    writes: [] as Write[],
    fail: {} as Record<string, { code?: string; message: string }>,
    rpcResult: { data: true, error: null } as { data: unknown; error: { message: string } | null },
    rpcCalls: [] as { name: string; args: Row }[],
  }
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'insert' | 'update' = 'select'
    let values: Row = {}
    let single: 'one' | 'maybe' | null = null
    let head = false
    const q = {
      select(_cols?: string, opts?: { head?: boolean }) {
        head = !!opts?.head
        return q
      },
      insert(v: Row) {
        mode = 'insert'
        values = v
        return q
      },
      update(v: Row) {
        mode = 'update'
        values = v
        return q
      },
      eq(c: string, v: unknown) {
        filters.push((r) => r[c] === v)
        return q
      },
      neq(c: string, v: unknown) {
        filters.push((r) => r[c] !== v)
        return q
      },
      in(c: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[c]))
        return q
      },
      is(c: string, v: unknown) {
        filters.push((r) => (r[c] ?? null) === v)
        return q
      },
      gt(c: string, v: unknown) {
        filters.push((r) => (r[c] as string) > (v as string))
        return q
      },
      /** Only the two forms scrim queries use: `col.eq.value` and `col.in.(a,b)`. */
      or(expr: string) {
        const parts = [...expr.matchAll(/(\w+)\.(?:eq\.([^,]+)|in\.\(([^)]*)\))/g)]
        filters.push((r) =>
          parts.some(([, c, one, many]) => (many?.split(',') ?? [one]).includes(r[c!] as string))
        )
        return q
      },
      order() {
        return q
      },
      limit() {
        return q
      },
      maybeSingle() {
        single = 'maybe'
        return q
      },
      single() {
        single = 'one'
        return q
      },
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        return run().then(resolve, reject)
      },
    }
    async function run() {
      const rows = (state.tables[table] ??= [])
      const matched = rows.filter((r) => filters.every((f) => f(r)))
      const failure = state.fail[`${table}.${mode}`]
      if (failure) return { data: null, count: null, error: failure }
      if (mode === 'insert') {
        const row = { id: `${table}-${rows.length + 1}`, ...values }
        rows.push(row)
        state.writes.push({ table, op: 'insert', values: row, ids: [row.id] })
        return { data: single ? row : [row], error: null }
      }
      if (mode === 'update') {
        for (const r of matched) Object.assign(r, values)
        if (matched.length) {
          state.writes.push({ table, op: 'update', values, ids: matched.map((r) => r.id) })
        }
        return { data: matched, error: null }
      }
      if (head) return { data: null, count: matched.length, error: null }
      if (single === 'one') {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'no rows' } }
      }
      if (single === 'maybe') return { data: matched[0] ?? null, error: null }
      return { data: matched, error: null }
    }
    return q
  }
  return {
    state,
    supabaseAdmin: {
      from,
      rpc: async (name: string, args: Row) => {
        if (name === 'consume_rate_limit') return { data: 0, error: null }
        if (name === 'scrim_add_request') return addRequest(args)
        if (name === 'scrim_add_offer') return addOffer(args)
        if (name === 'scrim_apply_move') return applyMove(args)
        state.rpcCalls.push({ name, args })
        return state.rpcResult
      },
    },
  }

  // The SQL functions in supabase/migrations/20261217_001_scrim_atomic_moves.sql, as far as the
  // route tests need: the same guards, writing through the same table paths so writes are logged.
  // Declared as functions: they're used by the return value's rpc above, so they must be hoisted.
  async function insert(table: string, values: Row) {
    return (await from(table).insert(values)) as {
      data: Row | null
      error: { message: string; code?: string } | null
    }
  }
  function sideOf(args: Row): Row {
    return args.p_team_id ? { team_id: args.p_team_id } : { profile_id: args.p_profile_id }
  }
  function isOpen(r: Row): boolean {
    return r.status === 'open' && (r.window_end as string) > new Date().toISOString()
  }

  async function addRequest(args: Row) {
    const side = sideOf(args)
    const key = Object.keys(side)[0]!
    const open = (state.tables.scrim_requests ?? []).filter(
      (r) => r[key] === Object.values(side)[0] && isOpen(r)
    )
    if (open.length >= (args.p_cap as number))
      return { data: null, error: { message: 'scrim_cap' } }
    const { data, error } = await insert('scrim_requests', {
      ...side,
      created_by: args.p_created_by,
      window_start: args.p_window_start,
      window_end: args.p_window_end,
      map_count: args.p_map_count,
      maps: args.p_maps,
      note: args.p_note,
      time_crunch: args.p_time_crunch,
    })
    return { data: (data as Row | null)?.id ?? null, error }
  }

  async function addOffer(args: Row) {
    const request = (state.tables.scrim_requests ?? []).find((r) => r.id === args.p_request_id)
    if (!request || !isOpen(request)) return { data: null, error: { message: 'scrim_conflict' } }
    const { data, error } = await insert('scrim_offers', {
      ...(args.p_id ? { id: args.p_id } : {}),
      request_id: args.p_request_id,
      ...sideOf(args),
      created_by: args.p_created_by,
      proposed_at: args.p_proposed_at,
      block_count: args.p_block_count,
      note: args.p_note,
    })
    return { data: (data as Row | null)?.id ?? null, error }
  }

  async function applyMove(args: Row) {
    const conflict = { data: null, error: { message: 'scrim_conflict' } }
    const request = (state.tables.scrim_requests ?? []).find((r) => r.id === args.p_request_id)
    if (
      !request ||
      request.status !== args.p_expect_status ||
      (request.accepted_offer_id ?? null) !== (args.p_expect_offer ?? null)
    )
      return conflict
    const effects = args.p_effects as Array<{ kind: string; id: string; from: string; to: string }>
    // Check every effect before writing any, as the SQL does with its rollback.
    for (const e of effects) {
      const table = e.kind === 'request' ? 'scrim_requests' : 'scrim_offers'
      const row = (state.tables[table] ?? []).find((r) => r.id === e.id)
      if (!row || row.status !== e.from) return conflict
    }
    for (const e of effects) {
      const table = e.kind === 'request' ? 'scrim_requests' : 'scrim_offers'
      const patch: Row = { status: e.to }
      if (e.kind === 'request' && args.p_cancel_by) {
        Object.assign(patch, {
          accepted_offer_id: null,
          scheduled_at: null,
          cancelled_at: new Date().toISOString(),
          cancelled_by: args.p_cancel_by,
        })
      }
      await from(table).update(patch).eq('id', e.id).eq('status', e.from)
    }
    return { data: true, error: null }
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: fake.supabaseAdmin }))

vi.mock('#lib/env-public.ts', () => ({ env: {} }))
const env = vi.hoisted(() => ({ dev: true }))
vi.mock('$app/env', () => ({
  get dev() {
    return env.dev
  },
  browser: false,
}))

// The Discord side is covered in src/lib/server/scrims; here, only that a change wakes it.
const discord = vi.hoisted(() => ({ kickScrimSync: vi.fn() }))
vi.mock('#lib/server/scrims/discord.ts', () => ({
  kickScrimSync: discord.kickScrimSync,
  refreshRequestAnnouncement: async () => undefined,
  scrimThreadUrl: () => null,
  scrimThreadsEnabled: () => false,
}))

import { actions } from './+page.server'

const { state } = fake
const NOW = '2026-12-08T12:00:00.000Z'
const iso = (hhmm: string) => `2026-12-08T${hhmm}:00.000Z`

const request = (team: string, extra: Row = {}) => ({
  id: `r-${team}`,
  team_id: team,
  profile_id: null,
  window_start: iso('13:00'),
  window_end: iso('16:00'),
  map_count: 1,
  maps: [],
  note: null,
  status: 'open',
  accepted_offer_id: null,
  ...extra,
})
type Row = Record<string, unknown>

function seed() {
  state.tables = {
    profiles: [
      ...[
        'p-cap-a',
        'p-cap-b',
        'p-cap-d',
        'p-cap-old',
        'p-cap-gone',
        'p-player-a',
        'p-free',
        'p-left-a',
        'p-last-a',
      ].map((id) => ({
        id,
        auth0_sub: `auth0|${id}`,
        role: 'member',
        display_name: id,
      })),
      { id: 'p-banned', auth0_sub: 'auth0|p-banned', role: 'banned', display_name: 'p-banned' },
    ],
    seasons: [
      { id: 's-1', is_active: true },
      { id: 's-0', is_active: false },
    ],
    teams: [
      { id: 'team-a', season_id: 's-1', approval_status: 'approved', status: 'active' },
      { id: 'team-b', season_id: 's-1', approval_status: 'approved', status: 'active' },
      { id: 'team-d', season_id: 's-1', approval_status: 'approved', status: 'active' },
      { id: 'team-gone', season_id: 's-1', approval_status: 'approved', status: 'disbanded' },
      { id: 'team-old', season_id: 's-0', approval_status: 'approved', status: 'active' },
    ],
    team_memberships: [
      // Left team-a this season, and played for team-a's id under a past season's team.
      {
        profile_id: 'p-left-a',
        team_id: 'team-a',
        role: 'player',
        is_active: false,
        left_at: '2026-12-01T00:00:00.000Z',
      },
      {
        profile_id: 'p-last-a',
        team_id: 'team-old',
        role: 'player',
        is_active: true,
        left_at: null,
      },
      { profile_id: 'p-cap-a', team_id: 'team-a', role: 'captain', is_active: true, left_at: null },
      { profile_id: 'p-cap-b', team_id: 'team-b', role: 'captain', is_active: true, left_at: null },
      { profile_id: 'p-cap-d', team_id: 'team-d', role: 'captain', is_active: true, left_at: null },
      {
        profile_id: 'p-cap-old',
        team_id: 'team-old',
        role: 'captain',
        is_active: true,
        left_at: null,
      },
      {
        profile_id: 'p-cap-gone',
        team_id: 'team-gone',
        role: 'captain',
        is_active: true,
        left_at: null,
      },
      {
        profile_id: 'p-player-a',
        team_id: 'team-a',
        role: 'player',
        is_active: true,
        left_at: null,
      },
    ],
    scrim_requests: [
      request('team-a', { id: '00000000-0000-4000-8000-000000000001' }),
      request('team-a', {
        id: '00000000-0000-4000-8000-000000000002',
        status: 'booked',
        window_start: iso('10:00'),
        window_end: iso('19:00'),
        accepted_offer_id: '00000000-0000-4000-8000-000000000003',
      }),
      request('team-a', {
        id: '00000000-0000-4000-8000-000000000004',
        status: 'booked',
        window_start: iso('10:00'),
        window_end: iso('19:00'),
        accepted_offer_id: '00000000-0000-4000-8000-000000000005',
      }),
      request('team-a', { id: '00000000-0000-4000-8000-000000000006', window_start: iso('10:00') }),
      request('team-a', {
        id: '00000000-0000-4000-8000-000000000007',
        window_start: iso('10:00'),
        window_end: iso('11:00'),
      }),
    ],
    scrim_offers: [
      {
        id: '00000000-0000-4000-8000-000000000008',
        request_id: '00000000-0000-4000-8000-000000000001',
        team_id: 'team-b',
        created_by: 'p-cap-b',
        proposed_at: iso('14:00'),
        note: null,
        status: 'pending',
      },
      {
        id: '00000000-0000-4000-8000-000000000009',
        request_id: '00000000-0000-4000-8000-000000000001',
        team_id: 'team-d',
        created_by: 'p-cap-d',
        proposed_at: iso('15:00'),
        note: null,
        status: 'pending',
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        request_id: '00000000-0000-4000-8000-000000000002',
        team_id: 'team-b',
        created_by: 'p-cap-b',
        proposed_at: iso('18:00'),
        note: null,
        status: 'accepted',
      },
      {
        id: '00000000-0000-4000-8000-000000000005',
        request_id: '00000000-0000-4000-8000-000000000004',
        team_id: 'team-b',
        created_by: 'p-cap-b',
        proposed_at: iso('11:00'),
        note: null,
        status: 'accepted',
      },
      {
        id: '00000000-0000-4000-8000-000000000010',
        request_id: '00000000-0000-4000-8000-000000000006',
        team_id: 'team-b',
        created_by: 'p-cap-b',
        proposed_at: iso('11:00'),
        note: null,
        status: 'pending',
      },
    ],
  }
  state.writes = []
  state.fail = {}
  state.rpcResult = { data: true, error: null }
  state.rpcCalls = []
  discord.kickScrimSync.mockClear()
}

beforeEach(() => {
  seed()
  env.dev = true
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
})
afterEach(() => vi.useRealTimers())

type Action =
  | 'post'
  | 'offer'
  | 'accept'
  | 'decline'
  | 'undoDecline'
  | 'withdraw'
  | 'withdrawOffer'
  | 'cancel'
  | 'edit'
const ALL_ACTIONS: Action[] = [
  'post',
  'offer',
  'accept',
  'decline',
  'undoDecline',
  'withdraw',
  'withdrawOffer',
  'cancel',
  'edit',
]

/** Call an action as `who` (a profile id, or null for signed out) with form fields. */
function call(
  name: Action,
  fields: Record<string, string | string[]>,
  who: string | null = 'p-cap-a'
) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) fd.append(key, v)
  }
  const event = {
    request: new Request('http://test.local/scrims', { method: 'POST', body: fd }),
    locals: { user: who ? { sub: `auth0|${who}` } : null },
    url: new URL('http://test.local/scrims'),
  }
  return (actions[name] as unknown as (e: unknown) => Promise<unknown>)(event)
}

/** The status a move answers: an action failure's status, or the status of a thrown error(). */
async function outcome(
  run: () => Promise<unknown>
): Promise<{ status: number; error?: string } | 'ok'> {
  try {
    const result = (await run()) as { status?: number; data?: { error?: string } }
    if (typeof result?.status === 'number')
      return { status: result.status, error: result.data?.error }
    return 'ok'
  } catch (e) {
    return { status: (e as { status: number }).status }
  }
}

const rowOf = (table: string, id: string) => state.tables[table].find((r) => r.id === id) as Row
const writes = () => state.writes

describe('scrim actions: who may act', () => {
  it.each(ALL_ACTIONS)(
    '%s refuses a signed-out caller with 401 and writes nothing',
    async (name) => {
      expect(await outcome(() => call(name, {}, null))).toMatchObject({ status: 401 })
      expect(writes()).toHaveLength(0)
    }
  )

  it.each(ALL_ACTIONS)(
    '%s refuses a restricted account with 403 and writes nothing',
    async (name) => {
      expect(await outcome(() => call(name, {}, 'p-banned'))).toMatchObject({ status: 403 })
      expect(writes()).toHaveLength(0)
    }
  )

  it.each([
    ['a player who is not a captain', 'p-player-a'],
    ['a captain whose only team is last season’s', 'p-cap-old'],
    ['a captain of a disbanded team', 'p-cap-gone'],
  ])('posts for %s as their own pickup side', async (_label, who) => {
    expect(await call('post', validPost(), who)).toEqual({ posted: true })
    expect(writes()[0]?.values).toMatchObject({ profile_id: who, created_by: who })
    expect(writes()[0]?.values).not.toHaveProperty('team_id')
  })

  it.each(ALL_ACTIONS)('%s answers 404 when production scrims are disabled', async (name) => {
    env.dev = false
    expect(await outcome(() => call(name, {}, 'p-cap-a'))).toEqual({ status: 404 })
    expect(writes()).toHaveLength(0)
  })
})

// Clear of team-a's seeded open and booked times (10:00–19:00), so the overlap check passes.
const validPost = (over: Record<string, string | string[]> = {}) => ({
  window_start: iso('20:00'),
  window_end: iso('23:00'),
  map_count: '1',
  ...over,
})

describe('post: validation rejects bad input before writing', () => {
  it.each([
    ['a missing start', { window_start: '' }, 'Pick a start and end time.'],
    [
      'a window that ends before it starts',
      { window_end: iso('12:30') },
      'The window must end after it starts.',
    ],
    [
      'a window already over',
      { window_start: iso('08:00'), window_end: iso('09:00') },
      'The window is already over.',
    ],
    ['a map count of 11', { map_count: '11' }, 'Choose 1 to 10 maps.'],
    ['an unknown map', { map_count: '1', maps: ['Not A Map'] }, 'Choose maps from the map list.'],
    [
      'a note over 500 characters',
      { note: 'x'.repeat(501) },
      'Keep the note to 500 characters or fewer.',
    ],
  ])('refuses %s with 400 and no insert', async (_label, over, message) => {
    const result = await outcome(() => call('post', validPost(over)))
    expect(result).toEqual({ status: 400, error: message })
    expect(writes()).toHaveLength(0)
  })

  it('refuses a seventh open request for the team, with no insert', async () => {
    // r-open and r-soon are already open; four more reach the cap of six.
    state.tables.scrim_requests.push(
      ...[11, 12, 13, 14].map((n) =>
        request('team-a', { id: `00000000-0000-4000-8000-0000000000${n}` })
      )
    )
    const result = await outcome(() => call('post', validPost()))
    expect(result).toMatchObject({ status: 400 })
    expect(writes()).toHaveLength(0)
  })
})

describe('post and edit: no overlap with your own posted or booked time', () => {
  it('refuses a post over one of your open requests, with no insert', async () => {
    const result = await outcome(() =>
      call('post', validPost({ window_start: iso('13:00'), window_end: iso('16:00') }))
    )
    expect(result).toEqual({
      status: 409,
      error: 'You already have a request open at that time. Edit it instead of posting another.',
    })
    expect(writes()).toHaveLength(0)
  })

  it('refuses a post over a scrim you booked as the poster', async () => {
    // team-a's request booked team-b's offer at 18:00 for one map.
    const result = await outcome(() =>
      call('post', validPost({ window_start: iso('18:30'), window_end: iso('19:30') }))
    )
    expect(result).toEqual({ status: 409, error: 'You have a scrim booked at that time.' })
    expect(writes()).toHaveLength(0)
  })

  it('refuses a post over a scrim you booked by offering, and allows the hour after it', async () => {
    const clash = await outcome(() =>
      call('post', validPost({ window_start: iso('18:00'), window_end: iso('20:00') }), 'p-cap-b')
    )
    expect(clash).toEqual({ status: 409, error: 'You have a scrim booked at that time.' })
    expect(writes()).toHaveLength(0)
    expect(
      await call(
        'post',
        validPost({ window_start: iso('19:00'), window_end: iso('21:00') }),
        'p-cap-b'
      )
    ).toEqual({ posted: true })
  })

  it('lets an edit overlap the request being edited, but not your other requests', async () => {
    const R = '00000000-0000-4000-8000-000000000020'
    state.tables.scrim_requests.push(
      request('team-b', { id: R, window_start: iso('20:00'), window_end: iso('21:00') })
    )
    const fields = {
      request_id: R,
      window_start: iso('20:00'),
      window_end: iso('21:30'),
      map_count: '1',
    }
    expect(await call('edit', fields, 'p-cap-b')).toMatchObject({ edited: true })
    expect(
      await outcome(() =>
        call('edit', { ...fields, window_start: iso('17:30'), window_end: iso('19:00') }, 'p-cap-b')
      )
    ).toEqual({ status: 409, error: 'You have a scrim booked at that time.' })
  })
})

describe('post: main write path', () => {
  it('posts for the captain’s own team, not one named in the form', async () => {
    const result = await call(
      'post',
      validPost({
        team_id: 'team-b',
        maps: ['Haven'],
        note: 'Scrim?',
        time_crunch: 'Out by 3:30',
      })
    )
    expect(result).toEqual({ posted: true })
    const inserted = writes().find((w) => w.table === 'scrim_requests')?.values
    expect(inserted).toMatchObject({
      team_id: 'team-a',
      created_by: 'p-cap-a',
      window_start: iso('20:00'),
      window_end: iso('23:00'),
      map_count: 1,
      note: 'Scrim?',
      time_crunch: 'Out by 3:30',
    })
    expect(discord.kickScrimSync).toHaveBeenCalledOnce()
  })
})

describe('offer: a captain may offer a 15-minute slot on someone else’s open request', () => {
  it('refuses to let a team offer on its own request, with no insert', async () => {
    const result = await outcome(() =>
      call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000001',
          proposed_at: iso('14:00'),
          block_count: '1',
        },
        'p-cap-a'
      )
    )
    expect(result).toEqual({ status: 400, error: "You can't offer on your own request." })
    expect(writes()).toHaveLength(0)
  })

  it('refuses a time that is not a 15-minute slot inside the window', async () => {
    const result = await outcome(() =>
      call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000001',
          proposed_at: iso('14:10'),
          block_count: '1',
        },
        'p-cap-b'
      )
    )
    expect(result).toMatchObject({ status: 400 })
    expect(writes()).toHaveLength(0)
  })

  it('refuses a time that has already passed, with 409 and no insert', async () => {
    const result = await outcome(() =>
      call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000001',
          proposed_at: iso('11:30'),
          block_count: '1',
        },
        'p-cap-b'
      )
    )
    expect(result).toMatchObject({ status: 409 })
    expect(writes()).toHaveLength(0)
  })

  it('refuses an offer on a request whose window is over', async () => {
    const result = await outcome(() =>
      call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000007',
          proposed_at: iso('11:30'),
          block_count: '1',
        },
        'p-cap-b'
      )
    )
    expect(result).toMatchObject({ status: 409 })
    expect(writes()).toHaveLength(0)
  })

  it('refuses without a time to propose', async () => {
    expect(
      await outcome(() =>
        call('offer', { request_id: '00000000-0000-4000-8000-000000000001' }, 'p-cap-b')
      )
    ).toMatchObject({
      status: 400,
    })
    expect(writes()).toHaveLength(0)
  })

  it('answers 409 when the team already has a pending offer (unique index), and writes nothing', async () => {
    // Without team-b's seeded offer: a side has one pending offer per request.
    state.tables.scrim_offers.shift()
    state.fail['scrim_offers.insert'] = { code: '23505', message: 'duplicate key' }
    const result = await outcome(() =>
      call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000001',
          proposed_at: iso('14:00'),
          block_count: '1',
        },
        'p-cap-b'
      )
    )
    expect(result).toEqual({
      status: 409,
      error: 'You already have an offer on this request.',
    })
    expect(writes()).toHaveLength(0)
  })

  it('stores a two-hour offer ending at the window boundary', async () => {
    // Without team-b's seeded offer: a side has one pending offer per request.
    state.tables.scrim_offers.shift()
    rowOf('scrim_requests', '00000000-0000-4000-8000-000000000001').map_count = 2
    await call(
      'offer',
      {
        request_id: '00000000-0000-4000-8000-000000000001',
        proposed_at: iso('14:00'),
        block_count: '2',
      },
      'p-cap-b'
    )
    expect(writes()[0]).toMatchObject({ values: { block_count: 2 } })
  })

  it.each(['2', '0', '1.5', '6'])(
    'rejects an invalid or overlong block count of %s',
    async (block_count) => {
      rowOf('scrim_requests', '00000000-0000-4000-8000-000000000001').map_count = 2
      const result = await outcome(() =>
        call(
          'offer',
          {
            request_id: '00000000-0000-4000-8000-000000000001',
            proposed_at: iso('15:00'),
            block_count,
          },
          'p-cap-b'
        )
      )
      expect(result).toMatchObject({ status: 400 })
      expect(writes()).toHaveLength(0)
    }
  )

  it('refuses a player’s offer on their own team’s request', async () => {
    const result = await call(
      'offer',
      {
        request_id: '00000000-0000-4000-8000-000000000001',
        proposed_at: iso('14:30'),
        block_count: '1',
      },
      'p-player-a'
    )
    expect(result).toMatchObject({
      status: 409,
      data: { error: expect.stringMatching(/same team/) },
    })
    expect(writes()).toHaveLength(0)
  })

  it.each(['p-left-a', 'p-last-a'])(
    'lets %s, no longer on the team, offer and be booked',
    async (player) => {
      expect(
        await call(
          'offer',
          {
            request_id: '00000000-0000-4000-8000-000000000001',
            proposed_at: iso('14:30'),
            block_count: '1',
          },
          player
        )
      ).toEqual({ offered: true })
      state.tables.scrim_offers.push({
        id: '00000000-0000-4000-8000-000000000098',
        request_id: '00000000-0000-4000-8000-000000000001',
        team_id: null,
        profile_id: player,
        created_by: player,
        proposed_at: iso('16:00'),
        note: null,
        status: 'pending',
      })
      expect(
        await call('accept', { offer_id: '00000000-0000-4000-8000-000000000098' }, 'p-cap-a')
      ).toEqual({ accepted: true })
    }
  )

  it('refuses to book a teammate’s offer', async () => {
    state.tables.scrim_offers.push({
      id: '00000000-0000-4000-8000-000000000099',
      request_id: '00000000-0000-4000-8000-000000000001',
      team_id: null,
      profile_id: 'p-player-a',
      created_by: 'p-player-a',
      proposed_at: iso('16:00'),
      note: null,
      status: 'pending',
    })
    const result = await call(
      'accept',
      { offer_id: '00000000-0000-4000-8000-000000000099' },
      'p-cap-a'
    )
    expect(result).toMatchObject({
      status: 409,
      data: { error: expect.stringMatching(/same team/) },
    })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000001').status).toBe('open')
  })

  it('records the offer under the offering captain’s team', async () => {
    // Without team-b's seeded offer: a side has one pending offer per request.
    state.tables.scrim_offers.shift()
    const result = await call(
      'offer',
      {
        request_id: '00000000-0000-4000-8000-000000000001',
        proposed_at: iso('14:00'),
        block_count: '1',
        team_id: 'team-d',
        note: ' fine ',
      },
      'p-cap-b'
    )
    expect(result).toEqual({ offered: true })
    expect(writes()[0]).toMatchObject({
      table: 'scrim_offers',
      values: {
        request_id: '00000000-0000-4000-8000-000000000001',
        team_id: 'team-b',
        created_by: 'p-cap-b',
        note: 'fine',
      },
    })
  })

  it('records a pickup side’s offer under its player', async () => {
    expect(
      await call(
        'offer',
        {
          request_id: '00000000-0000-4000-8000-000000000001',
          proposed_at: iso('14:30'),
          block_count: '1',
        },
        'p-free'
      )
    ).toEqual({ offered: true })
    expect(writes()[0]!.values).toMatchObject({
      request_id: '00000000-0000-4000-8000-000000000001',
      profile_id: 'p-free',
    })
    expect(writes()[0]!.values).not.toHaveProperty('team_id')
  })

  it('lets a pickup side withdraw its own offer, but not accept it', async () => {
    state.tables.scrim_offers.push({
      id: '00000000-0000-4000-8000-000000000013',
      request_id: '00000000-0000-4000-8000-000000000001',
      team_id: null,
      profile_id: 'p-player-a',
      proposed_at: iso('14:30'),
      note: null,
      status: 'pending',
    })
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000013' }, 'p-player-a')
      )
    ).toMatchObject({ status: 404 })
    expect(
      await call(
        'withdrawOffer',
        { offer_id: '00000000-0000-4000-8000-000000000013' },
        'p-player-a'
      )
    ).toEqual({
      withdrawnOffer: true,
    })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000013').status).toBe('withdrawn')
  })
})

describe('decline and withdrawOffer: only the right team may move an offer', () => {
  it('lets the poster decline a pending offer, and only that one', async () => {
    expect(
      await call('decline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
    ).toEqual({ declined: true })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('declined')
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000009').status).toBe('pending')
  })

  it('refuses an offering team declining its own offer (only the poster decides), writing nothing', async () => {
    expect(
      await outcome(() =>
        call('decline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-b')
      )
    ).toMatchObject({
      status: 404,
    })
    expect(writes()).toHaveLength(0)
    expect(discord.kickScrimSync).not.toHaveBeenCalled()
  })

  it('lets the offering team withdraw its own pending offer', async () => {
    expect(
      await call('withdrawOffer', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-b')
    ).toEqual({
      withdrawnOffer: true,
    })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('withdrawn')
  })

  it('refuses a different team withdrawing someone else’s offer, writing nothing', async () => {
    expect(
      await outcome(() =>
        call('withdrawOffer', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-d')
      )
    ).toMatchObject({ status: 404 })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('pending')
    expect(writes()).toHaveLength(0)
  })

  it('lets the poster undo a decline, restoring the pending offer', async () => {
    await call('decline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
    expect(
      await call('undoDecline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
    ).toEqual({ restored: true })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('pending')
  })

  it('refuses undoing a decline that is not the poster’s, writing nothing', async () => {
    await call('decline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
    expect(
      await outcome(() =>
        call('undoDecline', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-b')
      )
    ).toMatchObject({
      status: 404,
    })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('declined')
  })

  it('answers 404 for an offer that does not exist', async () => {
    expect(
      await outcome(() =>
        call('decline', { offer_id: '00000000-0000-4000-8000-000000000014' }, 'p-cap-a')
      )
    ).toEqual({
      status: 404,
    })
  })
})

describe('edit: only the poster changes an open request', () => {
  const R1 = '00000000-0000-4000-8000-000000000001'
  const edit = (over: Record<string, string | string[]> = {}) =>
    validPost({ request_id: R1, map_count: '2', maps: ['Haven'], note: 'Later?', ...over })

  it('refuses another team editing the request, without calling the edit RPC', async () => {
    expect(await outcome(() => call('edit', edit(), 'p-cap-b'))).toMatchObject({ status: 404 })
    expect(fake.state.rpcCalls).toHaveLength(0)
  })

  it('refuses bad input before the RPC', async () => {
    expect(await outcome(() => call('edit', edit({ map_count: '11' })))).toMatchObject({
      status: 400,
      error: 'Choose 1 to 10 maps.',
    })
    expect(fake.state.rpcCalls).toHaveLength(0)
  })

  it('saves through the locked edit RPC as the poster’s side, reporting declined offers', async () => {
    fake.state.rpcResult = { data: 2, error: null }
    expect(await call('edit', edit())).toEqual({ edited: true, declined: 2 })
    expect(fake.state.rpcCalls).toEqual([
      {
        name: 'scrim_edit_request',
        args: expect.objectContaining({
          p_request_id: R1,
          p_side: 'team-a',
          p_map_count: 2,
          p_maps: ['Haven'],
          p_note: 'Later?',
          p_time_crunch: null,
        }),
      },
    ])
  })

  it('answers 409 when the request booked or closed while editing', async () => {
    fake.state.rpcResult = { data: null, error: { message: 'scrim_conflict' } }
    expect(await outcome(() => call('edit', edit()))).toMatchObject({ status: 409 })
  })
})

describe('withdraw: only the poster takes its request down', () => {
  it('refuses another team withdrawing the request, leaving it and its offers alone', async () => {
    expect(
      await outcome(() =>
        call('withdraw', { request_id: '00000000-0000-4000-8000-000000000001' }, 'p-cap-b')
      )
    ).toMatchObject({ status: 404 })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000001').status).toBe('open')
    expect(writes()).toHaveLength(0)
  })

  it('withdraws the request and declines its pending offers', async () => {
    expect(
      await call('withdraw', { request_id: '00000000-0000-4000-8000-000000000001' }, 'p-cap-a')
    ).toEqual({ withdrawn: true })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000001').status).toBe('withdrawn')
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000008').status).toBe('declined')
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000009').status).toBe('declined')
  })
})

describe('accept: the lifecycle decides, then the booking RPC runs', () => {
  it('refuses accepting an offer on another team’s request, and does not call the booking RPC', async () => {
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-b')
      )
    ).toMatchObject({
      status: 404,
    })
    expect(fake.state.rpcCalls).toHaveLength(0)
  })

  it('refuses accepting an offer whose time has already passed, with 409 and no RPC', async () => {
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000010' }, 'p-cap-a')
      )
    ).toEqual({
      status: 409,
      error: 'That time has passed. Choose another time.',
    })
    expect(fake.state.rpcCalls).toHaveLength(0)
  })

  it('refuses accepting an offer on a request that is no longer open, without the RPC', async () => {
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000003' }, 'p-cap-a')
      )
    ).toEqual({
      status: 409,
      error: 'This request is no longer open. Choose another request.',
    })
    expect(fake.state.rpcCalls).toHaveLength(0)
  })

  it('books through the RPC with the offer id, and reports accepted', async () => {
    expect(
      await call('accept', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
    ).toEqual({ accepted: true })
    expect(fake.state.rpcCalls).toEqual([
      { name: 'accept_scrim_offer', args: { p_offer_id: '00000000-0000-4000-8000-000000000008' } },
    ])
  })

  it('answers 409 when the RPC says the offer can no longer be accepted', async () => {
    state.rpcResult = { data: false, error: null }
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
      )
    ).toEqual({
      status: 409,
      error: 'This scrim can no longer be booked. The offer was withdrawn or expired.',
    })
  })

  it('answers 500 when the RPC errors', async () => {
    state.rpcResult = { data: null, error: { message: 'boom' } }
    expect(
      await outcome(() =>
        call('accept', { offer_id: '00000000-0000-4000-8000-000000000008' }, 'p-cap-a')
      )
    ).toEqual({
      status: 500,
    })
  })
})

describe('cancel: either booked team may cancel before the start, which reopens or closes the request', () => {
  it('refuses a third team cancelling someone else’s booking, writing nothing', async () => {
    expect(
      await outcome(() =>
        call('cancel', { request_id: '00000000-0000-4000-8000-000000000002' }, 'p-cap-d')
      )
    ).toEqual({
      status: 404,
      error: 'Booked scrim not found.',
    })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000002').status).toBe('booked')
    expect(writes()).toHaveLength(0)
  })

  it('refuses to cancel once the scrim has started, writing nothing', async () => {
    expect(
      await outcome(() =>
        call('cancel', { request_id: '00000000-0000-4000-8000-000000000004' }, 'p-cap-a')
      )
    ).toEqual({
      status: 409,
      error: 'This scrim has already started and can no longer be cancelled.',
    })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000004').status).toBe('booked')
    expect(writes()).toHaveLength(0)
  })

  it('reopens the request while its window still runs, clears the booking, and cancels the offer', async () => {
    expect(
      await call('cancel', { request_id: '00000000-0000-4000-8000-000000000002' }, 'p-cap-b')
    ).toEqual({ cancelled: true })
    expect(rowOf('scrim_requests', '00000000-0000-4000-8000-000000000002')).toMatchObject({
      status: 'open',
      accepted_offer_id: null,
      cancelled_by: 'p-cap-b',
    })
    expect(rowOf('scrim_offers', '00000000-0000-4000-8000-000000000003').status).toBe('cancelled')
  })
})

describe('teams made before their season is active', () => {
  const OFFERED = '00000000-0000-4000-8000-000000000031'
  const POSTED = '00000000-0000-4000-8000-000000000030'
  beforeEach(() => {
    Object.assign(state.tables.seasons[0]!, { is_active: false, starts_on: '2027-01-10' })
    // Posted by a player before the teams were made, with an offer from a player on no team.
    state.tables.scrim_requests.push(
      request('x', {
        id: POSTED,
        team_id: null,
        profile_id: 'p-player-a',
        window_start: iso('20:00'),
        window_end: iso('22:00'),
      })
    )
    state.tables.scrim_offers.push({
      id: OFFERED,
      request_id: POSTED,
      team_id: null,
      profile_id: 'p-free',
      proposed_at: iso('20:00'),
      note: null,
      status: 'pending',
    })
    state.tables.team_memberships.push({
      profile_id: 'p-last-a',
      team_id: 'team-a',
      role: 'player',
      is_active: true,
      left_at: null,
    })
  })

  it('posts for a captain as their team', async () => {
    const free = validPost({ window_start: iso('22:00') })
    expect(await call('post', free, 'p-cap-a')).toEqual({ posted: true })
    expect(writes()[0]!.values).toMatchObject({ team_id: 'team-a' })
  })

  it.each(['p-cap-a', 'p-player-a'])(
    'lets %s answer an offer on the player’s post',
    async (who) => {
      expect(await call('decline', { offer_id: OFFERED }, who)).toEqual({ declined: true })
    }
  )

  it.each(['p-last-a', 'p-cap-b', 'p-free'])('refuses %s answering it', async (who) => {
    for (const move of ['accept', 'decline'] as const)
      expect(await outcome(() => call(move, { offer_id: OFFERED }, who))).toMatchObject({
        status: 404,
      })
    expect(await outcome(() => call('withdraw', { request_id: POSTED }, who))).toMatchObject({
      status: 404,
    })
    expect(writes()).toHaveLength(0)
    expect(state.rpcCalls).toHaveLength(0)
  })

  it('edits a player’s post for their captain under the side the database has', async () => {
    const fields = validPost({ request_id: POSTED })
    expect(await call('edit', fields, 'p-cap-a')).toMatchObject({ edited: true })
    expect(state.rpcCalls[0]!.args).toMatchObject({ p_side: 'p-player-a' })
    expect(await outcome(() => call('edit', fields, 'p-last-a'))).toMatchObject({ status: 404 })
  })

  it('refuses a post over a teammate’s, for the captain and for players', async () => {
    expect(await outcome(() => call('post', validPost(), 'p-cap-a'))).toMatchObject({ status: 409 })
    expect(await outcome(() => call('post', validPost(), 'p-last-a'))).toEqual({
      status: 409,
      error: 'Your team already has a request open at that time.',
    })
    expect(writes()).toHaveLength(0)
  })

  it('takes one pending offer per team, whoever on it sends the second', async () => {
    const fields = { request_id: POSTED, proposed_at: iso('21:00'), block_count: '1' }
    expect(await call('offer', fields, 'p-cap-b')).toEqual({ offered: true })
    Object.assign(state.tables.scrim_offers.at(-1)!, { status: 'pending' })
    state.tables.team_memberships.push({
      profile_id: 'p-left-a',
      team_id: 'team-b',
      role: 'player',
      is_active: true,
      left_at: null,
    })
    expect(await outcome(() => call('offer', fields, 'p-left-a'))).toEqual({
      status: 409,
      error: 'Your team already has an offer on this request.',
    })
  })
})
