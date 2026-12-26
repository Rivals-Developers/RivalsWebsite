import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeMatchFromDiscord, runDiscordSync, syncMatchToDiscord } from './sync'
import { notifyMatchCancelled, notifyMatchScheduled } from '#lib/server/notifications/events.ts'

// A small in-memory stand-in for the supabase-js query builder. It filters,
// writes and embeds the way sync.ts uses them, and records every write.
const db = vi.hoisted(() => {
  type Row = Record<string, unknown>
  type Op = 'select' | 'insert' | 'update' | 'upsert' | 'delete'
  const tables: Record<string, Row[]> = {}
  const writes: Array<{ table: string; op: Op }> = []
  const failures: Array<{ table: string; op: Op; error: { code?: string; message: string } }> = []
  let seq = 0

  // The relations sync.ts asks for inside a match select.
  function embed(table: string, row: Row, cols: string): Row {
    if (table !== 'matches') return { ...row }
    const team = (id: string | null) => (tables.teams ?? []).find((t) => t.id === id) ?? null
    const out: Row = { ...row }
    if (cols.includes('team_a:')) out.team_a = team(row.team_a_id as string | null)
    if (cols.includes('team_b:')) out.team_b = team(row.team_b_id as string | null)
    if (cols.includes('match_streams (')) {
      out.match_streams = (tables.match_streams ?? []).filter((s) => s.match_id === row.id)
    }
    return out
  }

  function query(table: string) {
    let op: Op = 'select'
    let cols = '*'
    let returning = false
    let payload: Row | Row[] | undefined
    let conflict: string[] = []
    let mode: 'many' | 'maybe' | 'single' = 'many'
    const preds: Array<(r: Row) => boolean> = []
    const rows = () => (tables[table] ??= [])
    const where = (pred: (r: Row) => boolean) => {
      preds.push(pred)
      return builder
    }
    const run = () => {
      const failed = failures.findIndex((f) => f.table === table && f.op === op)
      if (failed >= 0) return { data: null, error: failures.splice(failed, 1)[0]!.error }
      const matching = () => rows().filter((r) => preds.every((p) => p(r)))
      let data: unknown
      if (op === 'select') {
        // PostgREST returns at most 1000 rows, without saying it left any out.
        data = matching()
          .slice(0, 1000)
          .map((r) => embed(table, r, cols))
      } else if (op === 'insert' || op === 'upsert') {
        writes.push({ table, op })
        const list = Array.isArray(payload) ? payload : [payload!]
        const saved = list.map((v) => {
          const hit =
            op === 'upsert' && conflict.length
              ? rows().find((r) => conflict.every((c) => r[c] === v[c]))
              : undefined
          if (hit) return Object.assign(hit, v)
          const row = { id: `id${++seq}`, ...v }
          rows().push(row)
          return row
        })
        data = Array.isArray(payload) ? saved : saved[0]
      } else if (op === 'update') {
        writes.push({ table, op })
        data = matching().map((r) => Object.assign(r, payload))
      } else {
        writes.push({ table, op })
        const gone = matching()
        tables[table] = rows().filter((r) => !gone.includes(r))
        data = gone
      }
      if (mode === 'many') return { data: returning || op === 'select' ? data : null, error: null }
      const first = Array.isArray(data) ? (data[0] ?? null) : data
      if (mode === 'single' && !first) return { data: null, error: { message: 'no rows' } }
      return { data: first, error: null }
    }
    const builder: Record<string, unknown> = {
      select(c = '*') {
        cols = c
        returning = true
        return builder
      },
      insert(v: Row | Row[]) {
        op = 'insert'
        payload = v
        return builder
      },
      upsert(v: Row, opts?: { onConflict?: string }) {
        op = 'upsert'
        payload = v
        conflict = opts?.onConflict?.split(',') ?? []
        return builder
      },
      update(v: Row) {
        op = 'update'
        payload = v
        return builder
      },
      delete() {
        op = 'delete'
        return builder
      },
      eq: (c: string, v: unknown) => where((r) => (r[c] ?? null) === (v ?? null)),
      neq: (c: string, v: unknown) => where((r) => r[c] !== v),
      is: (c: string, v: unknown) => where((r) => (v === null ? r[c] == null : r[c] === v)),
      not: (c: string, _is: 'is', _null: null) => where((r) => r[c] != null),
      in: (c: string, list: unknown[]) => where((r) => list.includes(r[c])),
      gt: (c: string, v: string) =>
        where((r) => new Date(r[c] as string).getTime() > new Date(v).getTime()),
      lt: (c: string, v: string) =>
        where((r) => new Date(r[c] as string).getTime() < new Date(v).getTime()),
      gte: (c: string, v: string) =>
        where((r) => new Date(r[c] as string).getTime() >= new Date(v).getTime()),
      lte: (c: string, v: string) =>
        where((r) => new Date(r[c] as string).getTime() <= new Date(v).getTime()),
      order: () => builder,
      maybeSingle() {
        mode = 'maybe'
        return builder
      },
      single() {
        mode = 'single'
        return builder
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    }
    return builder
  }

  return {
    tables,
    get writes() {
      return writes
    },
    /** Replace all tables with a copy of `init`, and clear the write log. */
    seed(init: Record<string, Row[]>) {
      for (const key of Object.keys(tables)) delete tables[key]
      Object.assign(tables, structuredClone(init))
      writes.length = 0
      failures.length = 0
    },
    rows: (table: string): Row[] => tables[table] ?? [],
    failNext(table: string, op: Op, error: { code?: string; message: string }) {
      failures.push({ table, op, error })
    },
    client: { from: (table: string) => query(table) },
  }
})

// The Discord side: events live in a map, and the calls mutate it like Discord does.
const api = vi.hoisted(() => {
  const events = new Map<string, Record<string, unknown>>()
  let seq = 0
  return {
    events,
    reset() {
      events.clear()
      seq = 0
    },
    discordConfig: vi.fn(() => ({ token: 'token', guildId: 'g1' })),
    getBotUserId: vi.fn(async () => 'bot'),
    // Discord drops ended and cancelled events from the list; the fake keeps them.
    listEvents: vi.fn(async () => [...events.values()]),
    getEvent: vi.fn(async (_config: unknown, id: string) => events.get(id) ?? null),
    createEvent: vi.fn(async (_config: unknown, body: Record<string, unknown>) => {
      const event = { id: `new${++seq}`, guild_id: 'g1', creator_id: 'bot', status: 1, ...body }
      events.set(event.id, event)
      return event
    }),
    updateEvent: vi.fn(async (_config: unknown, id: string, body: Record<string, unknown>) => {
      const event = events.get(id)
      if (!event) throw new Error(`no event ${id}`)
      Object.assign(event, body)
      return event
    }),
    deleteEvent: vi.fn(async (_config: unknown, id: string) => {
      events.delete(id)
    }),
  }
})

const env = vi.hoisted(() => ({}) as Record<string, string | undefined>)

vi.mock('$env/dynamic/private', () => ({ env }))
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: db.client }))
vi.mock('#lib/server/seasons/resolve.ts', () => ({ resolveTargetSeasonId: async () => 'season-1' }))
vi.mock('#lib/server/notifications/events.ts', () => ({
  notifyMatchCancelled: vi.fn(async () => {}),
  notifyMatchScheduled: vi.fn(async () => {}),
}))
vi.mock('./api', () => api)

const NOW = new Date('2026-12-08T12:00:00Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const SITE = 'https://site.test'
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString()

const TEAMS = [
  { id: 'ta', name: 'Sentinels', tag: 'SEN', season_id: 'season-1', approval_status: 'approved' },
  { id: 'tb', name: 'Cloud9', tag: 'C9', season_id: 'season-1', approval_status: 'approved' },
  { id: 'tc', name: 'Liquid', tag: 'LQ', season_id: 'season-1', approval_status: 'approved' },
]

function seedMatch(over: Record<string, unknown> = {}) {
  return {
    id: 'm1',
    status: 'scheduled',
    approval_status: 'approved',
    scheduled_at: at(3 * DAY),
    best_of: 3,
    team_a_id: 'ta',
    team_b_id: 'tb',
    season_id: 'season-1',
    metadata: {},
    ...over,
  }
}

/** A link row as the site wrote it at its last sync: both sides agree. */
function seedLink(over: Record<string, unknown> = {}) {
  return {
    guild_event_id: 'e1',
    guild_id: 'g1',
    match_id: 'm1',
    origin: 'site',
    closed_at: null,
    site_start: at(3 * DAY),
    site_twitch_url: null,
    site_teams_key: 'ta|tb',
    event_start: at(3 * DAY),
    event_location: 'TBD',
    ...over,
  }
}

/** A Discord event for the seeded match, as the sync itself would have made it. */
function discordEvent(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    guild_id: 'g1',
    name: 'Sentinels vs Cloud9 (Bo3)',
    description: `${SITE}/matches/m1`,
    scheduled_start_time: at(3 * DAY),
    status: 1,
    entity_type: 3,
    entity_metadata: { location: 'TBD' },
    creator_id: 'bot',
    ...over,
  }
}

beforeEach(() => {
  db.seed({ teams: TEAMS, matches: [seedMatch()] })
  api.reset()
  vi.clearAllMocks()
  env.SITE_URL = SITE
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('syncMatchToDiscord', () => {
  it('creates one event for an approved match inside the window and links it', async () => {
    await syncMatchToDiscord('m1', SITE)

    expect(api.createEvent).toHaveBeenCalledTimes(1)
    expect(api.createEvent.mock.calls[0]![1]).toMatchObject({
      name: 'Sentinels vs Cloud9 (Bo3)',
      scheduled_start_time: at(3 * DAY),
      description: `${SITE}/matches/m1`,
    })
    expect(db.rows('discord_match_events')).toEqual([
      expect.objectContaining({ guild_event_id: 'new1', match_id: 'm1', origin: 'site' }),
    ])
    expect(api.updateEvent).not.toHaveBeenCalled()
    expect(api.deleteEvent).not.toHaveBeenCalled()
  })

  it('creates nothing for a match that is unapproved, too far out, or already started', async () => {
    for (const over of [
      { approval_status: 'pending' },
      { scheduled_at: at(20 * DAY) },
      { scheduled_at: at(-DAY) },
    ]) {
      db.seed({ teams: TEAMS, matches: [seedMatch(over)] })
      await syncMatchToDiscord('m1', SITE)
    }

    expect(api.createEvent).not.toHaveBeenCalled()
    expect(db.rows('discord_match_events')).toEqual([])
  })

  it('does not bring back an event that was closed, but makes one once the match moves', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch()],
      discord_match_events: [seedLink({ guild_event_id: 'old', closed_at: at(-DAY) })],
    })

    await syncMatchToDiscord('m1', SITE)
    expect(api.createEvent).not.toHaveBeenCalled()

    db.tables.matches![0]!.scheduled_at = at(5 * DAY)
    await syncMatchToDiscord('m1', SITE)
    expect(api.createEvent).toHaveBeenCalledTimes(1)
  })

  it('a second sync with nothing changed writes nothing', async () => {
    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })
    api.events.set('e1', discordEvent())

    await syncMatchToDiscord('m1', SITE)
    await syncMatchToDiscord('m1', SITE)

    expect(db.writes).toEqual([])
    expect(api.createEvent).not.toHaveBeenCalled()
    expect(api.updateEvent).not.toHaveBeenCalled()
    expect(api.deleteEvent).not.toHaveBeenCalled()
  })

  it('a reschedule on the site moves the existing event and never makes a second one', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch({ scheduled_at: at(4 * DAY) })],
      discord_match_events: [seedLink()],
    })
    api.events.set('e1', discordEvent())

    await syncMatchToDiscord('m1', SITE)
    expect(api.createEvent).not.toHaveBeenCalled()
    expect(api.updateEvent).toHaveBeenCalledTimes(1)
    expect(api.updateEvent.mock.calls[0]![2]).toMatchObject({ scheduled_start_time: at(4 * DAY) })
    expect(api.events.get('e1')!.scheduled_start_time).toBe(at(4 * DAY))

    await syncMatchToDiscord('m1', SITE)
    expect(api.updateEvent).toHaveBeenCalledTimes(1)
  })

  it('an event cancelled in Discord before it starts cancels the match, and is not deleted again', async () => {
    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })
    api.events.set('e1', discordEvent({ status: 4 }))

    await syncMatchToDiscord('m1', SITE)

    expect(db.rows('matches')[0]!.status).toBe('cancelled')
    expect(notifyMatchCancelled).toHaveBeenCalledWith('m1', null)
    expect(api.deleteEvent).not.toHaveBeenCalled()
    expect(api.updateEvent).not.toHaveBeenCalled()
    expect(db.rows('discord_match_events')[0]!.closed_at).not.toBeNull()
  })

  it('cancelling a match on the site deletes its scheduled event and closes the link', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch({ status: 'cancelled' })],
      discord_match_events: [seedLink()],
    })
    api.events.set('e1', discordEvent())

    await syncMatchToDiscord('m1', SITE)

    expect(api.deleteEvent).toHaveBeenCalledWith(expect.anything(), 'e1')
    expect(api.events.has('e1')).toBe(false)
    expect(db.rows('discord_match_events')[0]!.closed_at).not.toBeNull()
    expect(api.createEvent).not.toHaveBeenCalled()
  })

  it('a time moved in Discord moves the site match and is not sent back to Discord', async () => {
    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })
    api.events.set('e1', discordEvent({ scheduled_start_time: at(3 * DAY + 2 * HOUR) }))

    await syncMatchToDiscord('m1', SITE)

    expect(db.rows('matches')[0]!.scheduled_at).toBe(at(3 * DAY + 2 * HOUR))
    expect(notifyMatchScheduled).toHaveBeenCalledWith('m1', null)
    expect(api.updateEvent).not.toHaveBeenCalled()

    const writes = db.writes.length
    await syncMatchToDiscord('m1', SITE)
    expect(db.writes.length).toBe(writes)
  })

  it('a Twitch link set in Discord becomes the match stream, once', async () => {
    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })
    api.events.set(
      'e1',
      discordEvent({ entity_metadata: { location: 'https://twitch.tv/newchan' } })
    )

    await syncMatchToDiscord('m1', SITE)
    expect(db.rows('match_streams')).toEqual([
      expect.objectContaining({
        match_id: 'm1',
        platform: 'twitch',
        stream_url: 'https://twitch.tv/newchan',
        is_primary: true,
      }),
    ])

    const writes = db.writes.length
    await syncMatchToDiscord('m1', SITE)
    expect(db.writes.length).toBe(writes)
    expect(api.updateEvent).not.toHaveBeenCalled()
  })

  it('a new pairing renames the event, and a title typed in Discord is kept', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch({ team_b_id: 'tc' })],
      discord_match_events: [seedLink()],
    })
    api.events.set('e1', discordEvent())
    await syncMatchToDiscord('m1', SITE)
    expect(api.updateEvent.mock.calls[0]![2]).toMatchObject({ name: 'Sentinels vs Liquid (Bo3)' })

    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })
    api.updateEvent.mockClear()
    api.events.set('e1', discordEvent({ name: 'Scrim night' }))
    await syncMatchToDiscord('m1', SITE)
    expect(api.updateEvent).not.toHaveBeenCalled()
  })

  it('links the event to the configured site, not to the origin of the request', async () => {
    await syncMatchToDiscord('m1', 'https://preview.test')
    expect(api.createEvent.mock.calls[0]![1]).toMatchObject({
      description: `${SITE}/matches/m1`,
    })
  })

  it('leaves no link after a failed create, so the next sync retries it', async () => {
    api.createEvent.mockRejectedValueOnce(new Error('Discord 500'))

    await syncMatchToDiscord('m1', SITE)
    expect(db.rows('discord_match_events')).toEqual([])
    expect(console.error).toHaveBeenCalled()

    await syncMatchToDiscord('m1', SITE)
    expect(api.createEvent).toHaveBeenCalledTimes(2)
    expect(db.rows('discord_match_events')).toHaveLength(1)
  })

  it('a link that loses the race to another sync removes the duplicate event it made', async () => {
    db.failNext('discord_match_events', 'insert', { code: '23505', message: 'duplicate key' })

    await syncMatchToDiscord('m1', SITE)

    expect(api.createEvent).toHaveBeenCalledTimes(1)
    expect(api.events.size).toBe(0)
    expect(db.rows('discord_match_events')).toEqual([])
  })

  it('a link that fails for another reason also removes the event it just made', async () => {
    db.failNext('discord_match_events', 'insert', { code: '500', message: 'boom' })

    await syncMatchToDiscord('m1', SITE)

    expect(api.events.size).toBe(0)
    expect(console.error).toHaveBeenCalled()
  })
})

describe('removeMatchFromDiscord', () => {
  it('does nothing for a match that never had an event', async () => {
    db.seed({ teams: TEAMS, matches: [] })

    await removeMatchFromDiscord('m1', SITE)

    expect(api.getEvent).not.toHaveBeenCalled()
    expect(api.deleteEvent).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('deletes a scheduled event when its match is removed, and ends a live one as completed', async () => {
    db.seed({ teams: TEAMS, matches: [], discord_match_events: [seedLink()] })
    api.events.set('e1', discordEvent())
    await removeMatchFromDiscord('m1', SITE)
    expect(api.events.has('e1')).toBe(false)
    expect(db.rows('discord_match_events')[0]!.closed_at).not.toBeNull()

    db.seed({
      teams: TEAMS,
      matches: [],
      discord_match_events: [seedLink({ guild_event_id: 'e2' })],
    })
    api.events.set('e2', discordEvent({ id: 'e2', status: 2 }))
    await removeMatchFromDiscord('m1', SITE)
    expect(api.events.get('e2')!.status).toBe(3)
    expect(api.deleteEvent).toHaveBeenCalledTimes(1)
  })
})

describe('runDiscordSync', () => {
  it('creates events only for due matches without one, and a second run writes nothing', async () => {
    db.seed({
      teams: TEAMS,
      matches: [
        seedMatch({ id: 'm1' }),
        seedMatch({ id: 'm2' }),
        seedMatch({ id: 'm3', scheduled_at: at(20 * DAY) }),
      ],
      discord_match_events: [seedLink({ guild_event_id: 'e2', match_id: 'm2' })],
    })
    api.events.set('e2', discordEvent({ id: 'e2', description: `${SITE}/matches/m2` }))

    const first = await runDiscordSync(SITE)

    expect(first.created).toBe(1)
    expect(api.createEvent).toHaveBeenCalledTimes(1)
    expect(api.createEvent.mock.calls[0]![1]).toMatchObject({
      description: `${SITE}/matches/m1`,
    })
    expect(
      db
        .rows('discord_match_events')
        .map((l) => l.match_id)
        .sort()
    ).toEqual(['m1', 'm2'])

    db.writes.length = 0
    api.createEvent.mockClear()
    const second = await runDiscordSync(SITE)

    expect(second).toMatchObject({ created: 0, updated: 0, closed: 0, errors: [] })
    expect(db.writes).toEqual([])
    expect(api.createEvent).not.toHaveBeenCalled()
    expect(api.updateEvent).not.toHaveBeenCalled()
  })

  it('a match moved on the site gets its event moved by the scheduled run, not a second event', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch({ scheduled_at: at(4 * DAY) })],
      discord_match_events: [seedLink()],
    })
    api.events.set('e1', discordEvent())

    const report = await runDiscordSync(SITE)

    expect(api.createEvent).not.toHaveBeenCalled()
    expect(report.updated).toBe(1)
    expect(api.events.get('e1')!.scheduled_start_time).toBe(at(4 * DAY))
  })

  it('an event deleted in Discord closes its link and cancels a match not yet started, without a second delete', async () => {
    db.seed({ teams: TEAMS, matches: [seedMatch()], discord_match_events: [seedLink()] })

    const report = await runDiscordSync(SITE)

    expect(api.getEvent).toHaveBeenCalledWith(expect.anything(), 'e1')
    expect(report.closed).toBe(1)
    expect(db.rows('matches')[0]!.status).toBe('cancelled')
    expect(db.rows('discord_match_events')[0]!.closed_at).not.toBeNull()
    expect(api.createEvent).not.toHaveBeenCalled()
    expect(api.deleteEvent).not.toHaveBeenCalled()
  })

  it('imports an event a person made as a match, once, and never imports the bot’s own events', async () => {
    db.seed({ teams: TEAMS, matches: [] })
    api.events.set(
      'h1',
      discordEvent({
        id: 'h1',
        scheduled_start_time: at(10 * DAY),
        creator_id: 'human',
        description: 'Finals game',
        entity_metadata: { location: 'https://twitch.tv/somechan' },
      })
    )
    api.events.set('b1', discordEvent({ id: 'b1', scheduled_start_time: at(11 * DAY) }))

    const report = await runDiscordSync(SITE)

    expect(report.imported).toBe(1)
    const matches = db.rows('matches')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      team_a_id: 'ta',
      team_b_id: 'tb',
      scheduled_at: at(10 * DAY),
      status: 'scheduled',
      approval_status: 'approved',
      metadata: { discord_event_id: 'h1' },
    })
    expect(db.rows('match_streams')).toEqual([
      expect.objectContaining({
        match_id: matches[0]!.id,
        stream_url: 'https://twitch.tv/somechan',
        is_primary: true,
      }),
    ])
    expect(db.rows('discord_match_events')).toEqual([
      expect.objectContaining({
        guild_event_id: 'h1',
        match_id: matches[0]!.id,
        origin: 'discord',
      }),
    ])
    expect(api.createEvent).not.toHaveBeenCalled()
    expect(api.updateEvent).not.toHaveBeenCalled()

    const again = await runDiscordSync(SITE)
    expect(again.imported).toBe(0)
    expect(db.rows('matches')).toHaveLength(1)
  })

  it('attaches a person-made event to an existing match at the same time, and leaves a second one alone', async () => {
    db.seed({
      teams: TEAMS,
      matches: [
        seedMatch({ scheduled_at: at(20 * DAY) }),
        seedMatch({ id: 'm2', scheduled_at: at(25 * DAY) }),
      ],
      discord_match_events: [
        seedLink({
          guild_event_id: 'e2',
          match_id: 'm2',
          site_start: at(25 * DAY),
          event_start: at(25 * DAY),
        }),
      ],
    })
    api.events.set(
      'e2',
      discordEvent({
        id: 'e2',
        scheduled_start_time: at(25 * DAY),
        description: `${SITE}/matches/m2`,
      })
    )
    api.events.set(
      'h1',
      discordEvent({
        id: 'h1',
        name: 'Sentinels vs Cloud9',
        scheduled_start_time: at(20 * DAY),
        creator_id: 'human',
        description: '',
      })
    )
    api.events.set(
      'h2',
      discordEvent({
        id: 'h2',
        name: 'Sentinels vs Cloud9',
        scheduled_start_time: at(25 * DAY),
        creator_id: 'human',
        description: '',
      })
    )

    const report = await runDiscordSync(SITE)

    expect(report.adopted).toBe(1)
    expect(db.rows('matches')).toHaveLength(2)
    expect(db.rows('discord_match_events').find((l) => l.guild_event_id === 'h1')).toEqual(
      expect.objectContaining({ match_id: 'm1', origin: 'discord' })
    )
    expect(db.rows('discord_match_events').some((l) => l.guild_event_id === 'h2')).toBe(false)
    expect(api.deleteEvent).not.toHaveBeenCalled()
  })

  it('ignores a Discord event that is not scheduled, or whose title names no two teams', async () => {
    db.seed({ teams: TEAMS, matches: [] })
    api.events.set(
      'c1',
      discordEvent({
        id: 'c1',
        name: 'Sentinels vs Cloud9',
        scheduled_start_time: at(10 * DAY),
        status: 4,
        creator_id: 'human',
      })
    )
    api.events.set(
      's1',
      discordEvent({
        id: 's1',
        name: 'Scrim night',
        scheduled_start_time: at(10 * DAY),
        creator_id: 'human',
      })
    )

    const report = await runDiscordSync(SITE)

    expect(report.imported).toBe(0)
    expect(report.errors).toEqual([])
    expect(db.rows('matches')).toEqual([])
    expect(db.rows('discord_match_events')).toEqual([])
  })

  it('one link failing to update does not stop the others', async () => {
    db.seed({
      teams: TEAMS,
      matches: [
        seedMatch({ scheduled_at: at(4 * DAY) }),
        seedMatch({ id: 'm2', scheduled_at: at(5 * DAY) }),
      ],
      discord_match_events: [
        seedLink({ guild_event_id: 'e1', match_id: 'm1' }),
        seedLink({
          guild_event_id: 'e2',
          match_id: 'm2',
          site_start: at(4 * DAY),
          event_start: at(4 * DAY),
        }),
      ],
    })
    api.events.set('e1', discordEvent({ id: 'e1' }))
    api.events.set(
      'e2',
      discordEvent({
        id: 'e2',
        scheduled_start_time: at(4 * DAY),
        description: `${SITE}/matches/m2`,
      })
    )
    api.updateEvent.mockRejectedValueOnce(new Error('Discord 500'))

    const report = await runDiscordSync(SITE)

    expect(report.errors).toEqual([expect.stringContaining('e1')])
    expect(report.updated).toBe(1)
    expect(api.events.get('e2')!.scheduled_start_time).toBe(at(5 * DAY))
  })

  it('leaves a closed link alone, and does not bring its event back', async () => {
    db.seed({
      teams: TEAMS,
      matches: [seedMatch()],
      discord_match_events: [seedLink({ guild_event_id: 'old', closed_at: at(-DAY) })],
    })
    api.events.set('old', discordEvent({ id: 'old', scheduled_start_time: at(2 * DAY) }))

    await runDiscordSync(SITE)

    expect(api.updateEvent).not.toHaveBeenCalled()
    expect(api.createEvent).not.toHaveBeenCalled()
  })

  it('still finds its links once more than 1,000 old ones have piled up', async () => {
    const old = Array.from({ length: 1000 }, (_, i) =>
      seedLink({ guild_event_id: `old${i}`, match_id: `gone${i}`, closed_at: at(-DAY) })
    )
    db.seed({
      teams: TEAMS,
      matches: [seedMatch(), seedMatch({ id: 'm2' })],
      discord_match_events: [
        ...old,
        seedLink(),
        seedLink({ guild_event_id: 'taken-down', match_id: 'm2', closed_at: at(-DAY) }),
      ],
    })
    api.events.set('e1', discordEvent())
    api.events.set('taken-down', discordEvent({ id: 'taken-down', creator_id: 'someone' }))

    const report = await runDiscordSync(SITE)

    expect(report).toMatchObject({ created: 0, imported: 0, adopted: 0, errors: [] })
    expect(api.createEvent).not.toHaveBeenCalled()
  })

  it('does nothing when the bot is not configured', async () => {
    api.discordConfig.mockReturnValueOnce(null as never)

    const report = await runDiscordSync(SITE)

    expect(report.configured).toBe(false)
    expect(api.listEvents).not.toHaveBeenCalled()
    expect(db.writes).toEqual([])
  })
})
