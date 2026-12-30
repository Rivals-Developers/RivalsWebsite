import { beforeEach, describe, expect, it, vi } from 'vitest'

// What the page reads and in what order; the actions are covered in page.server.test.ts.
const h = vi.hoisted(() => ({
  started: [] as string[],
  rows: [] as unknown[],
  side: null as unknown,
  tables: {} as Record<string, unknown[]>,
  queued: new Map<string, string>(),
  standings: vi.fn(),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from(table: string) {
      const q: Record<string, unknown> = {}
      for (const m of ['select', 'or', 'in', 'eq', 'gt', 'is', 'neq', 'order']) q[m] = () => q
      q.then = (resolve: (v: unknown) => unknown) => {
        h.started.push(table)
        return resolve({ data: h.tables[table] ?? h.rows, error: null })
      }
      return q
    },
  },
}))
vi.mock('#lib/env-public.ts', () => ({ env: {} }))
vi.mock('$app/env', () => ({ dev: true, browser: false }))
vi.mock('#lib/server/leaderboard/standings.ts', () => ({ loadStandings: h.standings }))
vi.mock('#lib/server/valorant/maps.ts', () => ({ getValorantMapList: async () => [] }))
vi.mock('#lib/server/scrims/maps.ts', () => ({ loadScrimMapOptions: async () => [] }))
vi.mock('#lib/server/scrims/discord.ts', () => ({
  kickScrimSync: () => undefined,
  scrimThreadUrl: () => null,
  scrimThreadsEnabled: () => false,
}))
vi.mock('#lib/server/teams/queued.ts', () => ({ loadQueuedTeams: async () => h.queued }))
vi.mock('#lib/server/auth/profile.ts', () => ({
  requireProfile: async () => {
    h.started.push('profile')
    return { id: 'p-a', role: 'user', display_name: 'A' }
  },
}))
vi.mock('#lib/server/scrims/sides.ts', async (original) => ({
  ...(await original<object>()),
  sideForProfile: async () => h.side,
}))

import { publicDataCache } from '#lib/server/cache.ts'
import { load } from './+page.server'

const team = (id: string) => ({ id, name: `Team ${id}`, tag: null, logo_url: null, stats: null })
const offer = (id: string, team_id: string) => ({
  id,
  request_id: 'r-b',
  team_id,
  profile_id: null,
  proposed_at: '2099-01-01T19:00:00.000Z',
  block_count: 1,
  note: `note from ${team_id}`,
  status: 'pending',
  thread_claimed_at: null,
  discord_thread_id: null,
})
const signedIn = { sub: 'auth0|a' }
const run = (user: unknown) =>
  load({ locals: { user } } as never) as Promise<{
    board: { requests: { offers: { id: string }[] }[]; sent: unknown[] } | null
    publicRequests: { team: { name: string }; offers: unknown[] }[]
  }>

beforeEach(() => {
  publicDataCache.clear()
  h.started = []
  h.tables = {}
  h.queued = new Map()
  h.side = { column: 'team_id', id: 'team-a', profileId: 'p-a' }
  h.standings.mockReset().mockResolvedValue({ rows: [team('team-a'), team('team-b')] })
  h.rows = [
    {
      id: 'r-b',
      team_id: 'team-b',
      profile_id: null,
      window_start: '2099-01-01T19:00:00.000Z',
      window_end: '2099-01-01T21:00:00.000Z',
      map_count: 1,
      maps: [],
      note: null,
      time_crunch: null,
      status: 'open',
      accepted_offer_id: null,
      offers: [offer('o-a', 'team-a'), offer('o-c', 'team-c')],
    },
  ]
})

describe('scrims page load', () => {
  it.each([
    ['signed out', null, ['scrim_requests']],
    ['signed in', signedIn, ['profile', 'scrim_requests']],
  ])('reads the requests without waiting for the standings, %s', async (_who, user, reads) => {
    let finish = (_: unknown) => {}
    h.standings.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const page = run(user)
    await new Promise((resolve) => setTimeout(resolve))
    expect(h.started.toSorted()).toEqual(reads)
    finish({ rows: [] })
    await page
  })

  it('asks for the standings table alone, without the bracket', async () => {
    await run(null)
    expect(h.standings).toHaveBeenCalledExactlyOnceWith(undefined, { tableOnly: true })
  })

  it('shows a side its own offers, never another side’s', async () => {
    const { board, publicRequests } = await run(signedIn)
    expect(board!.requests[0].offers.map((o) => o.id)).toEqual(['o-a'])
    expect(board!.sent).toHaveLength(1)
    expect(publicRequests).toEqual([])
  })

  it.each([
    ['signed-out', null],
    ['restricted', signedIn],
  ])('gives a %s viewer the open requests and no offers', async (_who, user) => {
    h.side = null
    const page = await run(user)
    expect(page.board).toBeNull()
    expect(page.publicRequests.map((r) => r.team.name)).toEqual(['Team team-b'])
    expect(page.publicRequests[0].offers).toEqual([])
    expect(JSON.stringify(page)).not.toContain('note from')
  })
})

describe('a team whose season is not active yet', () => {
  const row = (id: string, profile_id: string, offers: unknown[] = []) => ({
    ...(h.rows[0] as object),
    id,
    team_id: null,
    profile_id,
    offers,
  })
  type Shown = { id: string; team: { id: string; name: string }; manage?: boolean }
  const board = async () =>
    (
      (await load({ locals: { user: signedIn } } as never)) as {
        board: { me: { name: string }; requests: (Shown & { offers: Shown[] })[] }
      }
    ).board

  beforeEach(() => {
    // The standings only know the active season's teams.
    h.standings.mockResolvedValue({ rows: [] })
    h.tables = {
      seasons: [{ id: 's5', is_active: false, starts_on: '2099-01-01' }],
      teams: [{ id: 'timber', season_id: 's5', name: 'Timber', tag: 'TMB', logo_path: null }],
      profiles: [
        { id: 'p-a', display_name: 'A' },
        { id: 'p-mate', display_name: 'Mate' },
        { id: 'p-free', display_name: 'Free' },
      ],
      team_memberships: ['p-a', 'p-mate'].map((profile_id) => ({
        profile_id,
        team_id: 'timber',
        role: 'player',
      })),
    }
    h.side = { column: 'profile_id', id: 'p-a', profileId: 'p-a' }
    const offered = { ...offer('o-free', ''), team_id: null, profile_id: 'p-free' }
    h.rows = [row('r-mate', 'p-mate', [offered]), row('r-a', 'p-a'), row('r-free', 'p-free')]
  })

  it('shows a teammate’s request and its offers as the team’s, to look at only', async () => {
    const { me, requests } = await board()
    expect(me.name).toBe('Timber')
    expect(requests.map((r) => [r.id, r.team.name, r.manage])).toEqual([
      ['r-mate', 'Timber', false],
      ['r-a', 'Timber', true],
      ['r-free', 'Free Team', false],
    ])
    expect(requests[0]!.offers.map((o) => o.team.name)).toEqual(['Free Team'])
  })

  it('lets the captain manage it', async () => {
    h.side = { column: 'team_id', id: 'timber', profileId: 'p-a' }
    expect((await board()).requests.map((r) => r.manage)).toEqual([true, true, false])
  })

  it('names the team for signed-out visitors too', async () => {
    const { publicRequests } = await run(null)
    expect(publicRequests.map((r) => r.team.name)).toEqual(['Timber', 'Timber', 'Free Team'])
  })

  it('gives only teams the public can open a page', async () => {
    const pages = async () =>
      (await run(null)).publicRequests.map((r) => (r.team as { has_page?: boolean }).has_page)
    expect(await pages()).toEqual([true, true, undefined])
    h.queued = new Map([['timber', 's5']])
    expect(await pages()).toEqual([false, false, undefined])
  })
})
