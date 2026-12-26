import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  requests: [] as URL[],
  tables: {} as Record<string, Record<string, unknown>[]>,
}))
const preview = vi.hoisted(() => ({ load: vi.fn() }))

// The real query builder over a stubbed fetch that honours `eq` filters.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input))
        http.requests.push(url)
        const rows = (http.tables[url.pathname.split('/').at(-1)!] ?? []).filter((row) =>
          [...url.searchParams].every(
            ([key, value]) =>
              !value.startsWith('eq.') || !(key in row) || String(row[key]) === value.slice(3)
          )
        )
        return Response.json(rows, { headers: { 'content-range': `*/${rows.length}` } })
      },
    },
  }),
}))
vi.mock('#lib/server/valorant/maps.ts', () => ({
  getValorantMapLookup: async () => new Map(),
  mapThumbFor: () => null,
  parseVetoLine: () => null,
  resolveVetoActions: () => [],
}))
vi.mock('#lib/server/matches/preview.ts', () => ({ loadMatchPreview: preview.load }))
vi.mock('#lib/server/leaderboard/ranks.ts', () => ({ getSeasonStandingsRanks: async () => ({}) }))

const captain = { sub: 'cap', role: 'user', profileId: 'cap-id' }
const visitor = { sub: 'vis', role: 'user', profileId: 'vis-id' }
const admin = { sub: 'adm', role: 'admin', profileId: 'adm-id' }

const match = (status: string) => ({
  id: 'm1',
  season_id: 's1',
  status,
  approval_status: 'approved',
  best_of: 3,
  scheduled_at: '2026-01-01T00:00:00Z',
  team_a_id: 'a',
  team_b_id: 'b',
  team_a_score: 2,
  team_b_score: 0,
  winner_team_id: 'a',
  stage: null,
  metadata: {},
  veto_run: null,
  veto_prep: null,
  veto_revision: 0,
  team_a: { id: 'a', name: 'Alpha', tag: null, logo_path: null },
  team_b: { id: 'b', name: 'Bravo', tag: null, logo_path: null },
})

describe('/matches/[id] load', () => {
  let load: typeof import('./+page.server').load
  const open = (user: unknown = null) => {
    const locals = { user } as unknown as App.Locals
    return load({ params: { id: 'm1' }, locals }).then((page) => ({ page, locals }))
  }

  beforeEach(async () => {
    http.requests = []
    http.tables = {
      matches: [match('completed')],
      team_memberships: [
        {
          team_id: 'a',
          profile_id: 'cap-id',
          player_name: 'Cap',
          role: 'captain',
          is_active: true,
        },
      ],
    }
    preview.load.mockReset()
    vi.resetModules()
    ;({ load } = await import('./+page.server'))
  })

  it.each([
    ['a guest', null],
    ['another player', visitor],
  ])("never gives %s the captain's roster", async (_name, user) => {
    const own = await open(captain)
    expect(own.page.vetoCaptainTeamId).toBe('a')
    expect(own.page.vetoRosters).toEqual({ a: [{ id: 'cap-id', name: 'Cap' }] })

    const { page } = await open(user)
    expect(page.vetoCaptainTeamId).toBeNull()
    expect(page.vetoRosters).toEqual({})
    expect(page.report).toBeNull()
    expect(page.viewer).toEqual({ isAdmin: false, profileId: user?.profileId ?? null })
  })

  it('shares a finished match between guests and players, but not with admins', async () => {
    const scorecards = () =>
      http.requests.filter((url) => url.pathname.endsWith('/match_maps')).length
    await open()
    await open(visitor)
    await open(captain)
    expect(scorecards()).toBe(1)
    expect((await open(admin)).page.match.missing_stage).toBe(true)
    expect(scorecards()).toBe(2)
    expect((await open()).page.match.missing_stage).toBe(false)
  })

  it('never keeps an unfinished match, and does not wait for its preview', async () => {
    http.tables.matches = [match('scheduled')]
    let finish = (_value: unknown) => {}
    preview.load.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { page, locals } = await open()
    expect(locals.skipEdgeCache).toBe(true)
    finish({ ready: true })
    expect(await page.preview).toEqual({ ready: true })
    await open()
    expect(preview.load).toHaveBeenCalledTimes(2)
  })
})
