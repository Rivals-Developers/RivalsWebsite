import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const ID = '00000001-0000-4000-8000-000000000001'

const http = vi.hoisted(() => ({
  requests: [] as URL[],
  tables: {} as Record<string, unknown[]>,
  failing: null as string | null,
}))

// The real query builder over a stubbed fetch, so reads can be counted.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input))
        http.requests.push(url)
        if (url.pathname.endsWith(`/${http.failing}`))
          return Response.json({ message: 'down' }, { status: 400 })
        // Rows matched by name have no owner; the seeded ones all do.
        const byName = url.searchParams.get('profile_id') === 'is.null'
        const rows = byName ? [] : (http.tables[url.pathname.split('/').at(-1)!] ?? [])
        return Response.json(rows, { headers: { 'content-range': `*/${rows.length}` } })
      },
    },
  }),
}))
vi.mock('#lib/server/valorant/maps.ts', () => ({
  getValorantMapLookup: async () => new Map(),
  mapThumbFor: () => null,
}))

const mapRow = (id: string, kills: number) => ({
  id,
  created_at: '2026-01-02T00:00:00Z',
  match_id: 'm1',
  match_map_id: `map${id}`,
  player_name: 'Ace#NA1',
  puuid: 'pu',
  metadata_puuid: 'pu',
  team_id: 'a',
  agents: 'Jett',
  kills,
  deaths: 10,
  rounds: 20,
})
const map = (id: string, map_name: string) => ({
  id,
  map_name,
  is_voided: false,
  team_a_rounds: 13,
  team_b_rounds: 7,
})
const match = {
  id: 'm1',
  season_id: null,
  approval_status: 'approved',
  status: 'completed',
  scheduled_at: '2026-01-01T00:00:00Z',
  team_a_id: 'a',
  team_b_id: 'b',
  team_a_score: 2,
  team_b_score: 0,
  match_maps: [map('map1', 'Ascent'), map('map2', 'Bind')],
}

const input = (user: unknown = null, query = '') => ({
  params: { id: ID },
  url: new URL(`http://site.test/players/${ID}${query}`),
  locals: { user } as unknown as App.Locals,
})

describe('/players/[id] load', () => {
  let load: typeof import('./+page.server').load

  beforeEach(async () => {
    http.requests = []
    http.tables = {
      profiles: [{ id: ID, auth0_sub: 'me', display_name: 'Ace' }],
      player_match_map_stats: [mapRow('1', 20), mapRow('2', 12)],
      matches: [match],
      teams: [{ id: 'b', name: 'Bravo', tag: null, logo_path: null }],
    }
    // A fresh page cache for each test.
    vi.resetModules()
    ;({ load } = await import('./+page.server'))
  })

  it("builds the history and the map breakdown from one read of the player's maps", async () => {
    const page = await load(input())
    expect(page.matchHistory).toMatchObject([
      { kills: 32, deaths: 20, score: { us: 2, them: 0 }, opponent: { name: 'Bravo' } },
    ])
    expect(page.roleStats.mapStats.map((m) => [m.key, m.kills, m.maps_won])).toEqual([
      ['Ascent', 20, 1],
      ['Bind', 12, 1],
    ])
    const owned = http.requests.filter(
      (url) =>
        url.pathname.endsWith('/player_match_map_stats') &&
        url.searchParams.get('profile_id') === `eq.${ID}`
    )
    expect(owned).toHaveLength(1)
    // Two maps of one match: the match itself is read once, not once per map.
    expect(owned[0].searchParams.get('select')).not.toContain('matches')
    const matchReads = http.requests.filter((url) => url.pathname.endsWith('/matches'))
    expect(matchReads.map((url) => url.searchParams.get('id'))).toContain('in.(m1)')
  })

  it('shares the page per stats table, and keeps edit rights out of the shared copy', async () => {
    await load(input())
    const reads = http.requests.length
    await load(input())
    expect(http.requests).toHaveLength(reads)

    await load(input(null, '?batchId=other'))
    expect(http.requests.length).toBeGreaterThan(reads)

    const own = await load(input({ sub: 'me', role: 'player' }))
    expect(own.viewer.canEditRiotIdBase).toBe(true)
    expect((await load(input())).viewer.canEditRiotIdBase).toBe(false)
  })

  it('checks for unlinked stats only for someone who can link them', async () => {
    const checks = () =>
      http.requests.filter(
        (url) =>
          url.pathname.endsWith('/rivals_group_stats') &&
          url.searchParams.get('profile_id') === 'is.null'
      )
    await load(input())
    await load(input({ sub: 'other', role: 'user' }))
    expect(checks()).toHaveLength(0)
    await load(input({ sub: 'me', role: 'user' }))
    expect(checks().length).toBeGreaterThan(0)
  })

  it('sends a second set of breakdowns only when there are external events to leave out', async () => {
    http.tables.seasons = [{ id: 'ext', code: 'x', name: 'Shitter League', kind: 'external' }]
    expect((await load(input({ sub: 'me' }))).roleStatsNoExternal).toBeNull()

    http.tables.matches = [{ ...match, season_id: 'ext' }]
    const page = await load(input({ sub: 'me' }))
    expect(page.roleStats.mapStats).toHaveLength(2)
    expect(page.roleStatsNoExternal?.mapStats).toEqual([])
    expect(page.roleStatsNoExternal?.rosterSplit).toEqual({ subGames: 0, mainGames: 0 })
  })

  it('gives members the shared page with their own comment votes', async () => {
    const other = '00000002-0000-4000-8000-000000000002'
    http.tables.comments = [
      { id: 'c1', entity_type: 'player', entity_id: ID, profile_id: ID, body: 'gg' },
    ]
    http.tables.comment_votes = [{ comment_id: 'c1', profile_id: other, value: 1 }]
    const member = { sub: 'other', role: 'user', profileId: other }

    const own = await load(input(member))
    expect(own.comments).toBeInstanceOf(Promise)
    expect(await own.comments).toMatchObject([{ viewer_vote: 1, score: 1 }])
    expect(own.viewer).toEqual({ canEditRiotIdBase: false, profileId: other, isAdmin: false })

    // The guest reuses the member's load: no reads, and none of the member in it.
    const reads = http.requests.length
    const guest = await load(input())
    expect(http.requests).toHaveLength(reads)
    expect(guest.comments).toMatchObject([{ viewer_vote: 0, score: 1 }])
    expect(guest.viewer).toEqual({ canEditRiotIdBase: false, profileId: null, isAdmin: false })

    await (
      await load(input(member))
    ).comments
    const repeat = http.requests.slice(reads).map((url) => url.pathname.split('/').at(-1))
    expect([...new Set(repeat)].sort()).toEqual(['comment_votes', 'comments', 'profiles'])
  })

  it('does not keep a page with a failed read', async () => {
    http.failing = 'accolade_assignments'
    const first = input()
    await load(first)
    expect(first.locals.skipEdgeCache).toBe(true)
    http.failing = null
    const reads = http.requests.length
    const second = input()
    await load(second)
    expect(http.requests.length).toBeGreaterThan(reads)
    expect(second.locals.skipEdgeCache).toBeUndefined()
  })

  it('answers 404 for a player who does not exist', async () => {
    http.tables.profiles = []
    await expect(load(input())).rejects.toMatchObject({ status: 404 })
  })
})
