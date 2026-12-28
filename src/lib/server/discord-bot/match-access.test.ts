import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Who may change a match from its thread, and `/create-match out-of-group`. */

const MATCH = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const SEN = { id: '00000000-0000-4000-8000-00000000000a', name: 'Sentinels' }
const C9 = { id: '00000000-0000-4000-8000-00000000000b', name: 'Cloud9' }
const NRG = { id: '00000000-0000-4000-8000-00000000000c', name: 'NRG' }

const m = vi.hoisted(() => ({
  matchForThread: vi.fn(),
  loadSettableMatch: vi.fn(),
  setMatchTime: vi.fn(async () => {}),
  loadRosteredTeams: vi.fn(),
  setThreadStream: vi.fn(async () => {}),
  linkThreadToMatch: vi.fn(async () => {}),
  editOriginalResponse: vi.fn(async (..._args: unknown[]) => {}),
  insert: vi.fn(),
  pingMatchTeams: vi.fn(async (..._args: unknown[]) => {}),
}))

vi.mock('#lib/server/env.ts', () => ({ env: {} }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      insert: (row: unknown) => {
        m.insert(row)
        return { select: () => ({ single: async () => ({ data: { id: 'new' }, error: null }) }) }
      },
    }),
  },
}))
vi.mock('#lib/server/seasons/resolve.ts', () => ({ resolveTargetSeasonId: async () => 's5' }))
vi.mock('#lib/server/notifications/events.ts', () => ({
  notifyMatchScheduled: async () => {},
  notifyMatchCancelled: async () => {},
}))
vi.mock('#lib/server/discord/announce.ts', () => ({
  inBackground: (_label: string, work: () => Promise<unknown>) => void work(),
  pingMatchTeams: m.pingMatchTeams,
  postStreamSaved: async () => {},
}))
vi.mock('#lib/server/discord-events/api.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/discord-events/api.ts')>()),
  editOriginalResponse: m.editOriginalResponse,
}))
vi.mock('#lib/server/discord-events/sync.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/discord-events/sync.ts')>()),
  profileForDiscordUser: async () => 'profile-1',
  syncMatchToDiscord: async () => {},
}))
vi.mock('./set-time', async (original) => ({
  ...(await original<typeof import('./set-time')>()),
  matchForThread: m.matchForThread,
  loadSettableMatch: m.loadSettableMatch,
  setMatchTime: m.setMatchTime,
}))
vi.mock('./thread-match', async (original) => ({
  ...(await original<typeof import('./thread-match')>()),
  loadRosteredTeams: m.loadRosteredTeams,
  loadSeasonTeam: async (id: string) => [SEN, C9, NRG].find((t) => t.id === id) ?? null,
  setThreadStream: m.setThreadStream,
  settleReview: async () => {},
  flagTimeForReview: async () => {},
}))
vi.mock('./thread-sync', async (original) => ({
  ...(await original<typeof import('./thread-sync')>()),
  linkThreadToMatch: m.linkThreadToMatch,
}))

import { handleInteraction } from './interactions'

const PLAYER = '0'
const STAFF = String(1n << 34n)

const run = (name: string, options: Record<string, unknown>, permissions = PLAYER) =>
  handleInteraction(
    {
      type: 2,
      application_id: 'app',
      token: 'tok',
      data: {
        name,
        options: Object.entries(options).map(([key, value]) => ({ name: key, type: 3, value })),
      },
      member: { user: { id: 'u1' }, permissions },
      channel_id: 't1',
      channel: { id: 't1', type: 11, parent_id: 'forum' },
    },
    'https://rivals.example'
  )

const match = (id: string, a: typeof SEN, b: typeof SEN, status = 'scheduled') => ({
  id,
  status,
  approval_status: 'approved',
  scheduled_at: '2099-01-03T02:00:00Z',
  pairing: `${a.name} vs ${b.name}`,
  teamIds: [a.id, b.id],
})

let matches: Record<string, ReturnType<typeof match>>

beforeEach(() => {
  vi.clearAllMocks()
  matches = { [MATCH]: match(MATCH, SEN, C9), [OTHER]: match(OTHER, C9, NRG) }
  m.matchForThread.mockResolvedValue(MATCH)
  m.loadSettableMatch.mockImplementation(async (id: string) => matches[id] ?? null)
  m.loadRosteredTeams.mockResolvedValue([SEN])
})

const commands = [
  { name: 'set-time', options: { date: 'tomorrow', time: '7pm' }, effect: m.setMatchTime },
  { name: 'postpone', options: {}, effect: m.setMatchTime },
  { name: 'stream', options: { link: 'https://twitch.tv/caster' }, effect: m.setThreadStream },
  { name: 'link-match', options: { match: MATCH }, effect: m.linkThreadToMatch },
]

describe.each(commands)('/$name', ({ name, options, effect }) => {
  it.each([
    ['another team', [NRG]],
    ['no team', []],
  ])('privately refuses a player on %s', async (_who, teams) => {
    m.loadRosteredTeams.mockResolvedValue(teams)
    const res = await run(name, options)
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('Only players rostered')
    expect(effect).not.toHaveBeenCalled()
  })

  it('works for a player on either team', async () => {
    for (const team of [SEN, C9]) {
      effect.mockClear()
      m.loadRosteredTeams.mockResolvedValue([team])
      await run(name, options)
      await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce())
    }
  })

  it('works for staff on neither team', async () => {
    m.loadRosteredTeams.mockResolvedValue([])
    await run(name, options, STAFF)
    await vi.waitFor(() => expect(effect).toHaveBeenCalledOnce())
  })
})

describe('/link-match on a thread that already has a match', () => {
  beforeEach(() => m.matchForThread.mockResolvedValue(OTHER))

  it('stops a player taking another pair’s thread', async () => {
    const res = await run('link-match', { match: MATCH })
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('already for **Cloud9 vs NRG**')
    expect(m.linkThreadToMatch).not.toHaveBeenCalled()
  })

  it('lets a player in both matches, or staff, move it', async () => {
    m.loadRosteredTeams.mockResolvedValue([C9])
    await run('link-match', { match: MATCH })
    await run('link-match', { match: MATCH }, STAFF)
    expect(m.linkThreadToMatch).toHaveBeenCalledTimes(2)
  })

  it('frees the thread once its match is over', async () => {
    matches[OTHER] = match(OTHER, C9, NRG, 'cancelled')
    await run('link-match', { match: MATCH })
    expect(m.linkThreadToMatch).toHaveBeenCalledWith('t1', MATCH)
  })
})

describe('timezone option', () => {
  it('reaches the saved time in /set-time and /create-match', async () => {
    const when = { date: '1/5/2099', time: '8pm', timezone: 'ET' }
    await run('set-time', when)
    await vi.waitFor(() =>
      expect(m.setMatchTime).toHaveBeenCalledWith(
        expect.objectContaining({ scheduledAt: '2099-01-06T01:00:00.000Z' })
      )
    )
    m.matchForThread.mockResolvedValue(null)
    await run('create-match', { opponent: C9.id, ...when })
    await vi.waitFor(() =>
      expect(m.insert).toHaveBeenCalledWith(
        expect.objectContaining({ scheduled_at: '2099-01-06T01:00:00.000Z' })
      )
    )
  })
})

describe('/create-match out-of-group', () => {
  beforeEach(() => m.matchForThread.mockResolvedValue(null))

  it('marks the match out of group and says so', async () => {
    await run('create-match', { opponent: C9.id, 'out-of-group': true })
    await vi.waitFor(() => expect(m.editOriginalResponse).toHaveBeenCalledOnce())
    expect(m.insert).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { out_of_group: true } })
    )
    expect(m.editOriginalResponse.mock.calls[0]![2]).toMatchObject({
      content: expect.stringContaining('out of group'),
    })
    // The reply is an edit, which notifies no one, so the teams are pinged separately.
    expect(m.pingMatchTeams).toHaveBeenCalledExactlyOnceWith('new', {
      kind: 'created',
      url: 'https://rivals.example/matches/new',
      vetoUrl: 'https://rivals.example/matches/new#veto',
      scheduledAt: null,
    })
  })

  it.each([{}, { 'out-of-group': false }])('is a group match otherwise', async (options) => {
    await run('create-match', { opponent: C9.id, ...options })
    await vi.waitFor(() => expect(m.insert).toHaveBeenCalledOnce())
    expect(m.insert.mock.calls[0]![0]).not.toHaveProperty('metadata')
  })
})
