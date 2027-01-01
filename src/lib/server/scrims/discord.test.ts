import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscordConfig } from '#lib/server/discord-events/api.ts'

// Shared with the mocks below, which are hoisted above the imports.
const h = vi.hoisted(() => ({
  log: [] as string[],
  writes: [] as Array<Record<string, unknown>>,
  offers: [] as unknown[],
  followed: [] as unknown[],
  booked: [] as unknown[],
  tables: {} as Record<string, unknown[]>,
  notified: [] as Array<Record<string, unknown>>,
}))

vi.mock('#lib/server/env.ts', () => ({
  env: {
    DISCORD_SCRIMS_CHANNEL_ID: 'scrims-chan',
    DISCORD_GUILD_ID: 'guild',
    DISCORD_SCRIMS_MOD_ROLE_IDS: '123456789012345678',
  },
}))
vi.mock('#lib/scrims/enabled.ts', () => ({ scrimsEnabled: () => true }))
vi.mock('#lib/server/discord-events/sync.ts', () => ({ siteOrigin: (origin: string) => origin }))
vi.mock('#lib/server/discord/announce.ts', () => ({ inBackground: vi.fn() }))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  DiscordApiError: class extends Error {
    status = 0
  },
  discordConfig: () => ({ botToken: 'x', guildId: 'guild' }),
  createPrivateThread: vi.fn(async () => {
    h.log.push('createPrivateThread')
    return { id: 't1' }
  }),
  addThreadMember: vi.fn(async () => {}),
  deleteMessage: vi.fn(async () => {}),
  editMessage: vi.fn(async () => {
    h.log.push('editMessage')
  }),
  updateThread: vi.fn(async () => {}),
  pinMessage: vi.fn(async () => {}),
  // The bot can create the thread but not post in it, which is the case that used to loop.
  sendMessage: vi.fn(async () => {
    h.log.push('sendMessage')
    throw new Error('Missing Permissions')
  }),
}))
vi.mock('#lib/supabase/admin.ts', () => {
  // Answers just the queries the sync makes: open offers, requests, and team names.
  function query(table: string) {
    const filters: Array<[string, unknown[]]> = []
    let write: Record<string, unknown> | null = null
    const q: Record<string, unknown> = {}
    for (const method of [
      'select',
      'eq',
      'is',
      'or',
      'gt',
      'lt',
      'lte',
      'in',
      'neq',
      'not',
      'limit',
    ]) {
      q[method] = (...args: unknown[]) => {
        filters.push([method, args])
        return q
      }
    }
    q.update = (payload: Record<string, unknown>) => {
      write = payload
      h.writes.push(payload)
      h.log.push(`write ${Object.keys(payload).sort().join(',')}`)
      return q
    }
    q.insert = async (rows: Array<Record<string, unknown>>) => {
      if (table === 'notifications') h.notified.push(...rows)
      return { error: null }
    }
    q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(answer()).then(resolve, reject)
    function answer() {
      if (write) return { data: [{ id: 'o1' }], error: null }
      if (table === 'scrim_offers') {
        if (filters.some(([m, a]) => m === 'is' && a[0] === 'reminded_at'))
          return { data: h.booked, error: null }
        const openThreads = filters.some(
          ([m, a]) => m === 'is' && a[0] === 'discord_thread_id' && a[1] === null
        )
        const followed = filters.some(([m, a]) => m === 'not' && a[0] === 'discord_thread_id')
        return { data: openThreads ? h.offers : followed ? h.followed : [], error: null }
      }
      if (table === 'teams')
        return {
          data: [
            { id: 'team-a', name: 'Team A', season_id: 's5' },
            { id: 'team-b', name: 'Team B' },
          ],
          error: null,
        }
      return { data: h.tables[table] ?? [], error: null }
    }
    return q
  }
  return { supabaseAdmin: { from: query } }
})

import {
  addThreadMember,
  createPrivateThread,
  editMessage,
  sendMessage,
} from '#lib/server/discord-events/api.ts'
import { promptVersion, runScrimSync } from './discord'

const CONFIG = { botToken: 'x', guildId: 'guild' } as unknown as DiscordConfig
const offer = (overrides: Record<string, unknown> = {}) => ({
  id: 'o1',
  team_id: 'team-a',
  profile_id: null,
  status: 'pending',
  proposed_at: new Date(Date.now() + 36 * 3_600_000).toISOString(),
  block_count: null,
  note: null,
  discord_thread_id: null,
  discord_message_id: null,
  discord_status: null,
  thread_closed_at: null,
  request: { team_id: 'team-b', profile_id: null, status: 'open', map_count: 1, maps: [] },
  ...overrides,
})

beforeEach(() => {
  h.log.length = 0
  h.writes.length = 0
  h.offers.length = 0
  h.followed.length = 0
  h.booked.length = 0
  h.tables = {}
  h.notified.length = 0
  vi.clearAllMocks()
})

describe('runScrimSync: opening an offer thread', () => {
  it('saves the thread before posting the prompt, so a failed post leaves nothing to redo', async () => {
    h.offers.push(offer())

    const report = await runScrimSync(CONFIG, 'https://site.test')

    expect(createPrivateThread).toHaveBeenCalledTimes(1)
    // The thread is saved as soon as it exists. Then the prompt fails, and the claim is
    // kept, so the next run follows this thread rather than opening a second one.
    expect(h.log).toEqual([
      'write thread_claimed_at',
      'createPrivateThread',
      'write discord_status,discord_thread_id',
      'sendMessage',
    ])
    expect(h.writes.some((w) => w.thread_claimed_at === null)).toBe(false)
    expect(report.errors).toEqual(['o1: Missing Permissions'])
  })

  it('opens no thread for a pending offer whose request has been withdrawn', async () => {
    h.offers.push(
      offer({
        request: {
          team_id: 'team-b',
          profile_id: null,
          status: 'withdrawn',
          map_count: 1,
          maps: [],
        },
      })
    )

    await runScrimSync(CONFIG, 'https://site.test')

    expect(createPrivateThread).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe("runScrimSync: refreshing an open thread's buttons", () => {
  const booked = (version: number) =>
    offer({
      status: 'accepted',
      discord_thread_id: 't1',
      discord_message_id: 'm1',
      discord_status: 'accepted',
      discord_prompt_version: version,
    })

  it('rewrites an old prompt with Call a mod, without a new state note', async () => {
    h.followed.push(booked(0))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(editMessage).toHaveBeenCalledTimes(1)
    const prompt = vi.mocked(editMessage).mock.calls[0]![3] as {
      components: Array<{ components: Array<{ label: string }> }>
    }
    expect(prompt.components[0]!.components.map((b) => b.label)).toContain('Call a mod')
    expect(sendMessage).not.toHaveBeenCalled()
    expect(h.writes).toContainEqual(
      expect.objectContaining({ discord_prompt_version: promptVersion() })
    )
  })

  it('leaves an up-to-date prompt alone', async () => {
    h.followed.push(booked(promptVersion()))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(editMessage).not.toHaveBeenCalled()
  })
})

describe('runScrimSync: reminding a booked scrim', () => {
  const booked = (minutes: number, overrides: Record<string, unknown> = {}) =>
    offer({
      status: 'accepted',
      discord_status: 'accepted',
      discord_thread_id: 't1',
      discord_message_id: 'm1',
      discord_prompt_version: promptVersion(),
      proposed_at: new Date(Date.now() + minutes * 60_000).toISOString(),
      ...overrides,
    })

  it('claims the reminder, then posts it in the thread', async () => {
    h.booked.push(booked(45))
    vi.mocked(sendMessage).mockResolvedValueOnce({ id: 'note' } as never)

    const report = await runScrimSync(CONFIG, 'https://site.test')

    expect(report).toMatchObject({ reminded: 1, errors: [] })
    expect(h.log[0]).toBe('write reminded_at')
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      CONFIG,
      't1',
      expect.objectContaining({ content: expect.stringContaining('**Team A** vs **Team B**') })
    )
  })

  it('gives the claim back when the post fails, so the next run tries again', async () => {
    h.booked.push(booked(45))

    const report = await runScrimSync(CONFIG, 'https://site.test')

    expect(report).toMatchObject({ reminded: 0, errors: ['o1: Missing Permissions'] })
    expect(h.writes.at(-1)).toEqual({ reminded_at: null })
  })

  it('counts a last-minute booking note as the reminder', async () => {
    vi.mocked(sendMessage).mockResolvedValue({ id: 'note' } as never)
    h.followed.push(booked(30, { discord_status: 'pending' }))
    await runScrimSync(CONFIG, 'https://site.test')
    expect(h.writes).toContainEqual({ reminded_at: expect.any(String) })

    h.writes.length = 0
    h.followed.splice(0, 1, booked(180, { discord_status: 'pending' }))
    await runScrimSync(CONFIG, 'https://site.test')
    expect(h.writes.some((w) => 'reminded_at' in w)).toBe(false)
  })
})

describe('runScrimSync: who is brought into the thread', () => {
  // 8 PM Central, already the next day in UTC.
  const proposed_at = '2099-01-06T02:00:00Z'
  const everyone = ['111', '222', '333', '444']
  const added = () => vi.mocked(addThreadMember).mock.calls.map((call) => call[2])
  const notified = () => h.notified.map((n) => n.recipient_profile_id).sort()
  const followed = (overrides: Record<string, unknown>) =>
    offer({
      team_id: null,
      profile_id: 'p1',
      proposed_at,
      discord_status: 'pending',
      discord_thread_id: 't1',
      discord_message_id: 'm1',
      ...overrides,
    })

  beforeEach(() => {
    vi.mocked(sendMessage).mockReset()
    vi.mocked(sendMessage).mockResolvedValue({ id: 'm1' } as never)
    h.tables = {
      seasons: [{ id: 's5', is_active: false, starts_on: '2099-01-01' }],
      profiles: [{ id: 'p1', display_name: 'Ash', discord_id: '111' }],
      team_memberships: [
        { profile_id: 'p1', team_id: 'team-a', role: 'player', profiles: { discord_id: '111' } },
        { profile_id: 'p2', team_id: 'team-a', role: 'captain', profiles: { discord_id: '222' } },
        { profile_id: 'p3', team_id: 'team-b', role: 'captain', profiles: { discord_id: '333' } },
        { profile_id: 'p4', team_id: 'team-b', role: 'player', profiles: { discord_id: '444' } },
        // No Discord linked: only the site can reach them.
        { profile_id: 'p5', team_id: 'team-b', role: 'manager', profiles: { discord_id: null } },
      ],
    }
  })

  it('opens a pending offer with only who speaks for each side', async () => {
    h.offers.push(offer({ team_id: null, profile_id: 'p1', proposed_at }))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(vi.mocked(createPrivateThread).mock.calls[0]![2]).toBe('Scrim: Team A vs Team B')
    expect(vi.mocked(sendMessage).mock.calls[0]![2]).toMatchObject({
      content: expect.stringContaining('**Team A** offered'),
      allowed_mentions: { parse: [], users: ['111', '333'] },
    })
    expect(added()).toEqual(['111', '333'])
    expect(notified()).toEqual(['p1', 'p3', 'p5'])
    expect(h.notified[0]).toMatchObject({
      type: 'scrim_offered',
      title: 'Team A offered to scrim Team B',
      body: expect.stringMatching(/^Mon, Jan 5, 8:00\sPM Central\./),
      link: '/scrims',
    })
  })

  it('adds, pings and notifies both whole teams once the offer is accepted', async () => {
    h.followed.push(followed({ status: 'accepted' }))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(vi.mocked(sendMessage).mock.calls[0]![2]).toMatchObject({
      allowed_mentions: { parse: [], users: everyone },
    })
    expect(added()).toEqual(everyone)
    expect(notified()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'])
    expect(h.notified[0]).toMatchObject({ title: 'Your scrim vs Team B is booked' })
  })

  it('opens with both whole teams when the offer was accepted before it had a thread', async () => {
    h.offers.push(offer({ team_id: null, profile_id: 'p1', proposed_at, status: 'accepted' }))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(added()).toEqual(everyone)
  })

  it('adds nobody when the offer is declined', async () => {
    h.followed.push(followed({ status: 'declined' }))

    await runScrimSync(CONFIG, 'https://site.test')

    expect(vi.mocked(sendMessage).mock.calls[0]![2]).toMatchObject({
      allowed_mentions: { parse: [], users: ['111'] },
    })
    expect(added()).toEqual([])
    expect(h.notified).toEqual([])
  })
})
