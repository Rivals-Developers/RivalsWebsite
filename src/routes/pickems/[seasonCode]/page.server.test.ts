import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  requests: [] as URL[],
  tables: {} as Record<string, Array<Record<string, unknown>>>,
}))

// The real query builder over a stubbed fetch, so reads can be counted.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input))
        http.requests.push(url)
        let rows = http.tables[url.pathname.split('/').at(-1)!] ?? []
        for (const column of ['profile_id', 'auth0_sub']) {
          const wanted = url.searchParams.get(column)
          if (wanted) rows = rows.filter((row) => `eq.${row[column]}` === wanted)
        }
        // `.single()` asks for the row itself instead of a list.
        const single = new Headers(init?.headers).get('accept')?.includes('pgrst.object')
        return Response.json(single ? rows[0] : rows)
      },
    },
  }),
}))
vi.mock('#lib/server/leaderboard/ranks.ts', () => ({ getSeasonStandingsRanks: async () => ({}) }))

const event = (id: string, format: string, status: string) => ({
  id,
  season_id: 's1',
  format,
  title: id,
  status,
  lock_at: null,
  config: {},
  pickem_matches: [
    {
      slot_key: 'w1',
      group_key: 'Week 1',
      sort_order: 0,
      label: 'Match',
      points: 2,
      team_a_id: 'a',
      team_b_id: 'b',
      linked_match_id: null,
      actual_winner_id: null,
    },
  ],
})
const reads = (table: string) => http.requests.filter((url) => url.pathname.endsWith(`/${table}`))

describe('/pickems/[seasonCode] load', () => {
  type Page = Exclude<Awaited<ReturnType<typeof import('./+page.server').load>>, void>
  let open: (sub?: string, role?: string) => Promise<Page>

  beforeEach(async () => {
    http.requests = []
    http.tables = {
      seasons: [{ id: 's1', code: 's5', name: 'Season 5' }],
      pickem_events: [event('playoffs', 'bracket', 'draft'), event('weekly', 'matchups', 'open')],
      teams: [
        { id: 'a', name: 'Alpha', tag: 'A' },
        { id: 'b', name: 'Bravo', tag: 'B' },
      ],
      matches: [
        { id: 'm1', status: 'completed', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a' },
      ],
      profiles: [
        { id: 'p1', auth0_sub: 'me', role: 'user' },
        { id: 'p2', auth0_sub: 'boss', role: 'admin' },
      ],
      pickem_submissions: [
        {
          id: 'mine',
          profile_id: 'p1',
          created_at: '2026-12-01T00:00:00Z',
          payload: { picks: { w1: 'a' } },
          profiles: { id: 'p1', display_name: 'Ace' },
        },
      ],
    }
    // A fresh page cache for each test.
    vi.resetModules()
    const { load } = await import('./+page.server')
    open = (sub, role = 'user') =>
      load({
        params: { seasonCode: 's5' },
        locals: { user: sub ? { sub, role } : null },
      } as unknown as Parameters<typeof load>[0]) as Promise<Page>
  })

  it("reads both pick'ems at once and scores the entries", async () => {
    const page = await open()
    expect(reads('pickem_events')).toHaveLength(1)
    expect(reads('pickem_events')[0].searchParams.get('seasons.code')).toBe('eq.s5')
    expect(page.weekly?.submissions).toMatchObject([{ id: 'mine', score: 2 }])
    expect(page.weekly?.actualWinners).toEqual({ w1: 'a' })
  })

  it('shares the page between guests, and never a draft or personal picks', async () => {
    const admin = await open('boss', 'admin')
    expect(admin.playoffs?.preview).toBe(true)
    const own = await open('me')
    expect(own).toMatchObject({ me: { id: 'p1' }, playoffs: null })
    expect(own.weekly).toMatchObject({ mySubmission: { id: 'mine' }, viewer: { canEdit: true } })

    const guest = await open()
    expect(guest).toMatchObject({ me: null, playoffs: null })
    expect(guest.weekly).toMatchObject({ mySubmission: null, viewer: { canEdit: false } })
    const before = http.requests.length
    await open()
    expect(http.requests).toHaveLength(before)
  })

  it('shows a member their entry right after saving, and shares the published pickem data', async () => {
    http.tables.pickem_submissions[0].payload = { picks: { w1: 'b' } }
    await open('me')
    expect(reads('profiles')).toHaveLength(1)
    expect(reads('pickem_events')).toHaveLength(1)
    http.tables.pickem_submissions[0].payload = { picks: { w1: 'a' } }
    expect((await open('me')).weekly?.mySubmission?.payload.picks).toEqual({ w1: 'a' })
    // Shared pick'em events and results were served from cache on the second load.
    expect(reads('pickem_events')).toHaveLength(1)
  })

  it('adds every stage before playoffs, but only to a season of four groups', async () => {
    expect((await open()).stages).toBeNull()

    vi.resetModules()
    const { load } = await import('./+page.server')
    http.tables.seasons[0].metadata = { groups: ['A', 'B', 'C', 'D'] }
    http.tables.matches = [
      {
        id: 'm1',
        designation: '1-4 Swiss R1',
        status: 'scheduled',
        team_a_id: 'a',
        team_b_id: 'b',
      },
    ]
    const page = (await load({
      params: { seasonCode: 's5' },
      locals: { user: null },
    } as unknown as Parameters<typeof load>[0])) as Page
    expect(page.stages?.brackets.map((s: { key: string }) => s.key)).toEqual([
      'swiss-1-4',
      'swiss-5-8',
      'lcq',
      'grudge',
    ])
    expect(page.stages?.brackets[0]?.rounds[0]?.slots[0]).toMatchObject({
      matchId: 'm1',
      teamAId: 'a',
    })
    expect(page.stages?.teams.a?.name).toBe('Alpha')
  })

  it('pays out predictions without sending anyone’s to others', async () => {
    http.tables.seasons = [
      { id: 's1', code: 's5', name: 'Season 5', starts_on: '2026-11-02', metadata: {} },
    ]
    http.tables.pickem_events = [
      {
        ...event('weekly', 'matchups', 'open'),
        config: { rolling: { sisters: [['Group A', 'Group B']] } },
      },
    ]
    http.tables.matches = [
      {
        id: 'm1',
        status: 'completed',
        stage: 'regular',
        team_a_id: 'a',
        team_b_id: 'b',
        winner_team_id: 'a',
        scheduled_at: '2026-12-02T00:00:00Z',
        created_at: '2026-11-20T00:00:00Z',
      },
    ]
    http.tables.team_memberships = []
    http.tables.pickem_submissions = []
    const placed = (id: string, slot: string, team: string, points: number) => ({
      id: `${id}-${slot}`,
      profile_id: id,
      slot_key: slot,
      team_id: team,
      points,
      placed_at: '2026-12-01T00:00:00Z',
      profiles: { display_name: id },
    })
    http.tables.match_predictions = [
      placed('p1', 'w1', 'a', 100),
      placed('p1', 'secret', 'b', 50),
      placed('p2', 'w1', 'b', 300),
    ]

    const guest = await open()
    expect(guest.weekly).toBeNull()
    expect(guest.rolling?.slots).toMatchObject([{ key: 'w1', state: 'final', week: 5 }])
    // 600 points in the pool with the house's, and 200 of them on the winner.
    expect(guest.rolling?.boards.weeks).toMatchObject([
      {
        week: 5,
        entries: [
          { points: 200, won: 1 },
          { points: -300, won: 0 },
        ],
      },
    ])
    expect(
      guest.rolling?.boards.total.map((e: { user: { id: string }; rank: number }) => [
        e.user.id,
        e.rank,
      ])
    ).toEqual([
      ['p1', 1],
      ['p2', 2],
    ])
    // Points don't mix with the one-point picks of the season total.
    expect(guest.seasonBoard).toEqual([])
    // Matchups can go unplayed, so nobody is champion until an admin ends it.
    expect(guest.seasonChampionId).toBeNull()
    expect(JSON.stringify(guest)).not.toContain('secret')

    const mine = (await open('me')).rolling?.myPredictions
    expect(mine?.map((p: { slotKey: string }) => p.slotKey)).toEqual(['w1', 'secret'])
  })

  it('answers 404 when the season has only a draft, or does not exist', async () => {
    http.tables.pickem_events = [event('playoffs', 'bracket', 'draft')]
    await expect(open()).rejects.toMatchObject({ status: 404 })
    http.tables.seasons = []
    await expect(open()).rejects.toMatchObject({ status: 404 })
  })
})
