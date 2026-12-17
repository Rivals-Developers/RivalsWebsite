import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiscordConfig } from '$lib/server/discord-events/api'

// Shared with the mocks below, which are hoisted above the imports.
const h = vi.hoisted(() => ({
  log: [] as string[],
  writes: [] as Array<Record<string, unknown>>,
  offers: [] as unknown[],
}))

vi.mock('$env/dynamic/private', () => ({
  env: { DISCORD_SCRIMS_CHANNEL_ID: 'scrims-chan', DISCORD_GUILD_ID: 'guild' },
}))
vi.mock('$lib/scrims/enabled', () => ({ scrimsEnabled: () => true }))
vi.mock('$lib/server/discord-events/sync', () => ({ siteOrigin: (origin: string) => origin }))
vi.mock('$lib/server/discord/announce', () => ({ inBackground: vi.fn() }))
vi.mock('$lib/server/discord-events/api', () => ({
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
  editMessage: vi.fn(async () => {}),
  updateThread: vi.fn(async () => {}),
  // The bot can create the thread but not post in it, which is the case that used to loop.
  sendMessage: vi.fn(async () => {
    h.log.push('sendMessage')
    throw new Error('Missing Permissions')
  }),
}))
vi.mock('$lib/supabase/admin', () => {
  // Answers just the queries the sync makes: open offers, requests, and team names.
  function query(table: string) {
    const filters: Array<[string, unknown[]]> = []
    let write: Record<string, unknown> | null = null
    const q: Record<string, unknown> = {}
    for (const method of ['select', 'eq', 'is', 'or', 'gt', 'lt', 'in', 'neq', 'not', 'limit']) {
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
    q.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(answer()).then(resolve, reject)
    function answer() {
      if (write) return { data: [{ id: 'o1' }], error: null }
      if (table === 'scrim_offers') {
        const openThreads = filters.some(
          ([m, a]) => m === 'is' && a[0] === 'discord_thread_id' && a[1] === null
        )
        return { data: openThreads ? h.offers : [], error: null }
      }
      if (table === 'teams')
        return {
          data: [
            { id: 'team-a', name: 'Team A' },
            { id: 'team-b', name: 'Team B' },
          ],
          error: null,
        }
      return { data: [], error: null }
    }
    return q
  }
  return { supabaseAdmin: { from: query } }
})

import { createPrivateThread, sendMessage } from '$lib/server/discord-events/api'
import { runScrimSync } from './discord'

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
