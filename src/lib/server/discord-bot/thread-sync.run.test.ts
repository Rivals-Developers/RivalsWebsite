import { beforeEach, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({
  reads: [] as string[],
  tables: {} as Record<string, unknown[]>,
  threads: [] as Array<{ id: string; name: string; parent_id: string; last_message_id?: string }>,
  reading: 0,
  most: 0,
  loadVetoImportState: vi.fn(async () => ({
    source: 'legacy' as const,
    lines: [],
    metadata: null,
    revision: 1,
  })),
  listMessages: vi.fn(),
  sendMessage: vi.fn(async (..._args: unknown[]) => ({ id: 'sent' })),
  updateImportedVeto: vi.fn(async (..._args: unknown[]) => true),
}))

vi.mock('$env/dynamic/private', () => ({ env: { DISCORD_SCHEDULING_FORUM_ID: 'forum' } }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input, init) => {
        const table = new URL(String(input)).pathname.split('/').at(-1)!
        if ((init?.method ?? 'GET') !== 'GET') return new Response(null, { status: 204 })
        h.reads.push(table)
        return Response.json(h.tables[table] ?? [])
      },
    },
  }),
}))
vi.mock('#lib/server/seasons/resolve.ts', () => ({ resolveTargetSeasonId: async () => null }))
vi.mock('#lib/server/matches/veto.ts', () => ({
  loadVetoImportState: h.loadVetoImportState,
  updateImportedVeto: h.updateImportedVeto,
}))
vi.mock('#lib/server/discord-events/sync.ts', () => ({
  loadActiveSeasonTeams: async () => [],
  siteOrigin: (origin: string) => origin,
}))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  discordConfig: () => null,
  listActiveThreads: async () => h.threads,
  listMessages: h.listMessages,
  sendMessage: h.sendMessage,
  editMessage: vi.fn(),
  updateThread: vi.fn(),
}))

import { runThreadSync } from './thread-sync'

const COUNT = 10
const ids = Array.from({ length: COUNT }, (_, i) => String(i))
const team = (id: string, name: string, tag: string) => ({ id, name, tag, discord_role_id: null })
const VETO = `VP bans Lotus
NVG bans Fracture
VP picks Pearl (NVG Def)
NVG picks Haven (VP Atk)
VP bans Split
NVG bans Ascent
Breeze remains (VP Atk)`

beforeEach(() => {
  vi.clearAllMocks()
  h.reads = []
  h.most = 0
  h.threads = ids.map((i) => ({ id: `t${i}`, name: `thread ${i}`, parent_id: 'forum' }))
  h.tables = {
    discord_posts: ids.map((i) => ({ subject_id: `m${i}`, thread_id: `t${i}` })),
    matches: ids.map((i) => ({
      id: `m${i}`,
      status: 'scheduled',
      scheduled_at: '2099-01-01T00:00:00Z',
      best_of: 3,
      team_a: team('a', 'Vantage Point', 'VP'),
      team_b: team('b', 'Nova Gaming', 'NVG'),
      season: {
        metadata: {
          map_pool: ['Ascent', 'Breeze', 'Fracture', 'Haven', 'Lotus', 'Pearl', 'Split'],
        },
      },
    })),
  }
  h.listMessages.mockImplementation(async (_config: unknown, id: string) => {
    h.most = Math.max(h.most, ++h.reading)
    await new Promise((resolve) => setTimeout(resolve, 1))
    h.reading--
    if (id === 't3') throw new Error('Discord 500')
    return id === 't5' ? [{ id: '1', author: { id: 'cap' }, content: VETO }] : []
  })
})

it('reads every thread, a few at a time, and one failing does not stop the rest', async () => {
  const report = await runThreadSync({ token: 't', guildId: 'g' }, 'https://site.test')

  expect(h.listMessages.mock.calls.map((call) => call[1]).sort()).toEqual(ids.map((i) => `t${i}`))
  expect(h.most).toBe(4)
  expect(report.errors).toEqual(['thread t3: Discord 500'])
})

it('reads a hand-typed veto by team tag, loading all the matches together', async () => {
  const report = await runThreadSync({ token: 't', guildId: 'g' }, 'https://site.test')

  expect(report.vetoes).toBe(1)
  expect(h.updateImportedVeto).toHaveBeenCalledExactlyOnceWith(
    'm5',
    expect.anything(),
    expect.arrayContaining(['VP bans Lotus', 'Breeze decider · VP starts Attacker'])
  )
  expect(h.reads.filter((table) => table === 'matches')).toHaveLength(1)
  expect(h.reads).not.toContain('seasons')
})

it('skips unchanged idle threads within the edit-recheck window and reuses batch-loaded veto state', async () => {
  h.threads = [
    { id: 't0', name: 'thread 0', parent_id: 'forum', last_message_id: 'msg-100' },
    { id: 't1', name: 'thread 1', parent_id: 'forum', last_message_id: 'msg-200' },
  ]
  h.tables.discord_posts = [
    { subject_id: 'm0', thread_id: 't0' },
    { subject_id: 'm1', thread_id: 't1' },
  ]
  h.tables.discord_thread_vetoes = [
    {
      thread_id: 't0',
      match_id: 'm0',
      last_message_id: 'msg-100',
      team_ids: ['a', 'b'],
      updated_at: new Date().toISOString(),
    },
    {
      thread_id: 't1',
      match_id: 'm1',
      last_message_id: 'msg-199',
      team_ids: ['a', 'b'],
      updated_at: new Date().toISOString(),
    },
  ]
  h.tables.matches = [0, 1].map((i) => ({
    id: `m${i}`,
    status: 'scheduled',
    scheduled_at: '2099-01-01T00:00:00Z',
    best_of: 3,
    metadata: null,
    veto_run: null,
    veto_revision: 1,
    team_a: team('a', 'Vantage Point', 'VP'),
    team_b: team('b', 'Nova Gaming', 'NVG'),
    season: { metadata: {} },
  }))

  await runThreadSync({ token: 't', guildId: 'g' }, 'https://site.test')

  // t0 had no new message recently so Discord was not polled; t1 had a new message.
  expect(h.listMessages.mock.calls.map((call) => call[1])).toEqual(['t1'])
  // Batch-loaded veto_revision on matches avoided per-thread loadVetoImportState queries.
  expect(h.loadVetoImportState).not.toHaveBeenCalled()
})
