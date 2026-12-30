import { expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const TEAM = '00000002-0000-4000-8000-000000000001'
const ACE = '00000001-0000-4000-8000-000000000001'

const http = vi.hoisted(() => ({
  respond: (_table: string, _params: URLSearchParams): unknown[] => [],
}))

// The real query builder over a stubbed fetch.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        const url = new URL(String(input))
        return Response.json(http.respond(url.pathname.split('/').at(-1)!, url.searchParams))
      },
    },
  }),
}))
vi.mock('#lib/server/valorant/maps.ts', () => ({
  getValorantMapLookup: async () => new Map(),
  mapThumbFor: () => null,
}))

it("shows a past team its own season's stats, not the active season's", async () => {
  const stats = (acs: number) => [
    { profile_id: ACE, player_name: 'Ace', acs, kd: 1, adr: 100, rounds: 20, games: 1 },
  ]
  http.respond = (table, params) => {
    const season = params.get('season_id')
    const batch = params.get('import_batch_id') ?? params.get('id') ?? ''
    if (table === 'teams' && params.get('id') === `eq.${TEAM}`)
      return [
        {
          id: TEAM,
          name: 'Alpha',
          approval_status: 'approved',
          status: 'active',
          season_id: 'past',
          season: { id: 'past', name: 'Past Season', code: 'past', metadata: null },
        },
      ]
    if (table === 'seasons' && params.get('is_active'))
      return [{ id: 'now', name: 'Current Season', code: 'now', metadata: null }]
    if (table === 'seasons')
      return [{ id: 'past', name: 'Past Season', code: 'past', metadata: null }]
    if (table === 'team_memberships' && params.get('team_id') === `eq.${TEAM}`)
      return [{ id: 1, profile_id: ACE, player_name: 'Ace', role: 'player', is_active: true }]
    if (table === 'stat_import_batches' && season === 'eq.past') return [{ id: 'past-batch' }]
    if (table === 'stat_import_batches' && season === 'eq.now') return [{ id: 'now-batch' }]
    if (table === 'rivals_group_stats') return stats(batch.includes('past-batch') ? 250 : 150)
    return []
  }

  const { load } = await import('./+page.server')
  const page = await load({
    params: { id: TEAM },
    locals: { user: null } as unknown as App.Locals,
  })

  expect(page.roster[0].stats?.acs).toBe(250)
  expect(page.statsSeasonName).toBe('Past Season')
})
