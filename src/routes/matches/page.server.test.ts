import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  requests: [] as URL[],
  matches: [] as unknown[],
  down: '',
  queued: new Map<string, string>(),
}))

// The real query builder over a stubbed fetch, so reads can be counted.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    db: { retry: false },
    global: {
      fetch: async (input) => {
        const url = new URL(String(input))
        http.requests.push(url)
        const json = (body: unknown, status = 200) =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
          })
        if (url.pathname.endsWith('/seasons')) return json([{ id: 'ext' }])
        const table = url.pathname.split('/').at(-1)!
        if (http.down === table) return json({ message: 'down' }, 500)
        return json(table === 'teams' ? [team('a'), team('b')] : http.matches)
      },
    },
  }),
}))
vi.mock('#lib/server/teams/queued.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/teams/queued.ts')>()),
  loadQueuedTeams: async () => http.queued,
}))
vi.mock('#lib/server/teams/logo.ts', () => ({
  getTeamLogoUrl: (team: { logo_path: string | null }) =>
    team.logo_path && `http://logos/${team.logo_path}`,
}))
vi.mock('#lib/server/leaderboard/ranks.ts', () => ({
  getStandingsRanksForSeasons: async () => ({ a: 1 }),
}))
vi.mock('#lib/server/comments/recent.ts', () => ({ loadRecentComments: async () => [] }))
vi.mock('#lib/server/predictions.ts', () => ({ loadMatchOdds: async () => ({}) }))

const team = (id: string) => ({ id, name: id, tag: null, logo_path: `${id}.png` })
const match = {
  id: 'm1',
  season_id: 'ext',
  status: 'completed',
  best_of: 3,
  scheduled_at: '2026-01-01T00:00:00Z',
  ended_at: null,
  team_a_score: 2,
  team_b_score: 0,
  designation: 'Finals',
  team_a_id: 'a',
  team_b_id: 'b',
}
const as = (role?: string) => ({
  locals: { user: role ? { sub: role, role } : null } as unknown as App.Locals,
})

describe('/matches load', () => {
  let load: typeof import('./+page.server').load

  beforeEach(async () => {
    http.requests = []
    http.matches = [match]
    http.down = ''
    http.queued = new Map()
    // A fresh page cache for each test.
    vi.resetModules()
    ;({ load } = await import('./+page.server'))
  })

  it('reads the feed once for guests and members, and afresh for admins', async () => {
    const guest = await load(as())
    const reads = http.requests.length
    const member = await load(as('player'))
    expect(http.requests).toHaveLength(reads)
    expect(member.matches).toBe(guest.matches)
    expect(member.viewer.isAdmin).toBe(false)

    const admin = await load(as('admin'))
    expect(http.requests).toHaveLength(reads * 2)
    expect(admin.viewer.isAdmin).toBe(true)
  })

  it('sends only what the list shows, and never the whole metadata column', async () => {
    const { matches } = await load(as())
    expect(matches).toEqual([
      {
        id: 'm1',
        status: 'completed',
        best_of: 3,
        scheduled_at: '2026-01-01T00:00:00Z',
        ended_at: null,
        team_a_score: 2,
        team_b_score: 0,
        designation: 'Finals',
        external: true,
        team_a: { id: 'a', name: 'a', tag: null, logo_url: 'http://logos/a.png' },
        team_b: { id: 'b', name: 'b', tag: null, logo_url: 'http://logos/b.png' },
      },
    ])
    const select = http.requests.find((url) => url.pathname.endsWith('/matches'))!
    expect(select.searchParams.get('select')!.split(',')).not.toContain('metadata')
  })

  it('reads each team once and sends one copy of it, however many matches it played', async () => {
    http.matches = [match, { ...match, id: 'm2', team_a_id: 'b', team_b_id: 'a' }]
    const { matches } = await load(as())
    expect(matches[1].team_b).toBe(matches[0].team_a)
    const reads = http.requests.filter((url) => url.pathname.endsWith('/teams'))
    expect(reads.map((url) => url.searchParams.get('id'))).toEqual(['in.(a,b)'])
  })

  it('hides matches a queued team has yet to play, and keeps the ones it played', async () => {
    http.queued = new Map([['a', 's5']])
    http.matches = [match, { ...match, id: 'm2', status: 'scheduled' }]
    const { matches } = await load(as())
    expect(matches.map((m) => m.id)).toEqual(['m1'])
  })

  it.each(['matches', 'teams'])('does not keep a load whose %s read failed', async (table) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    http.down = table
    expect((await load(as())).loadFailed).toBe(true)
    http.down = ''
    expect((await load(as())).matches).toHaveLength(1)
  })
})
