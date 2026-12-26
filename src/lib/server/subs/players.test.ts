import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => import('#lib/server/players/fake-supabase.ts'))
const h = vi.hoisted(() => ({
  directory: new Map<string, Record<string, unknown>>(),
  scoring: vi.fn(),
  graph: { matches: [] as unknown[], rows: [] as unknown[] },
}))
vi.mock('#lib/server/players/directory.ts', () => ({
  loadPlayerDirectory: async (ids: string[]) =>
    new Map([...h.directory].filter(([id]) => ids.includes(id))),
}))
vi.mock('#lib/server/signups/performance.ts', () => ({
  loadScoringContext: h.scoring,
  loadPerformanceForPlayers: async () => new Map(),
}))
vi.mock('#lib/server/compare/graph.ts', () => ({ loadPlayerGraph: async () => h.graph }))

import { resetFakeDb } from '#lib/server/players/fake-supabase.ts'
import { loadPlayerFacts, loadRoster, loadSeasonRules } from './players'

const NOW = new Date('2026-12-16T18:00:00.000Z')
const PAST = '2026-12-01T00:00:00.000Z'
const LATER = '2026-12-30T00:00:00.000Z'
const ALL_TIME = '00000000-0000-4000-8000-000000000001'

const signup = (id: string, season: string, rank: string | null, extra = {}) => ({
  profile_id: id,
  season_id: season,
  status: 'approved',
  current_rank: rank,
  peak_rank: rank,
  computed_value: 18.2,
  manual_adjustment: 0,
  manual_value_override: null,
  high_cap_override: null,
  created_at: season === 's-2' ? '2026-11-01' : '2026-06-01',
  ...extra,
})
const mapRow = (id: number, map: string, agents: string) => ({
  id,
  match_map_id: map,
  profile_id: 'now',
  agents,
})

function seed(opensAt: string | null, extra = {}) {
  resetFakeDb({
    seasons: [
      { id: 's-2', code: 'S2', name: 'Two', is_active: true, calculator_opens_at: opensAt },
    ],
    player_signups: [
      signup('now', 's-1', 'Gold 1'),
      signup('now', 's-2', 'Diamond 1', { manual_adjustment: 0.5 }),
      signup('old', 's-1', 'Immortal 2'),
      signup('pending', 's-2', 'Radiant', { status: 'pending' }),
    ],
    ...extra,
  })
}
const facts = async (withStats = false) =>
  loadPlayerFacts(['now', 'old', 'pending'], await loadSeasonRules(NOW), { withStats })

beforeEach(() => {
  h.directory = new Map(
    ['now', 'old', 'pending'].map((id) => [id, { role: 'user', display_name: id, riot_name: null }])
  )
  h.scoring.mockReset().mockResolvedValue({ performance: new Map(), scale: null })
  h.graph = { matches: [], rows: [] }
})

describe('ratings', () => {
  it('uses this season’s approved rating, and estimates one from an earlier rank', async () => {
    seed(PAST)
    const by = await facts()
    expect(by.get('now')).toMatchObject({ rating: 18.7, estimated: false, high: false })
    // Without a scale the estimate is the rank's own points.
    expect(by.get('old')).toMatchObject({
      rating: 23,
      estimated: true,
      oldRank: true,
      high: true,
      immortal: true,
    })
    // A signup nobody approved is private.
    expect(by.get('pending')).toMatchObject({ rank: null, rating: null, estimated: false })
  })

  it.each([null, LATER])('sends none before release (%s)', async (opensAt) => {
    seed(opensAt)
    expect((await loadSeasonRules(NOW)).limits).toBeNull()
    for (const player of (await facts()).values())
      expect(player).toMatchObject({ rating: null, estimated: false, high: false, immortal: false })
    expect(h.scoring).not.toHaveBeenCalled()
  })
})

it('counts this season’s maps apart from the all-time totals', async () => {
  seed(PAST, {
    stat_import_batches: [
      {
        id: ALL_TIME,
        metadata: { source_season_batches: [ALL_TIME] },
        // The fake database has no `->` paths, so the filter reads this.
        'metadata->source_season_batches': [ALL_TIME],
      },
      { id: 'other', metadata: {} },
    ],
    rivals_group_stats: [
      { import_batch_id: ALL_TIME, profile_id: 'now', acs: 201, kd: 1.05, games: 40 },
      { import_batch_id: 'other', profile_id: 'now', acs: 300, kd: 2, games: 99 },
    ],
    player_match_map_stats: [
      mapRow(1, 'map-1', 'Jett'),
      mapRow(2, 'map-2', 'Omen'),
      mapRow(3, 'map-3', 'Omen'),
      mapRow(4, 'map-old', 'Sage'),
      { ...mapRow(5, 'map-old', 'Viper'), profile_id: 'old' },
    ],
  })
  const row = (match: string, map: string, acs: number) => ({
    match_id: match,
    match_map_id: map,
    profile_id: 'now',
    rounds: 20,
    acs,
    kills: 15,
    deaths: 10,
  })
  h.graph = {
    matches: [
      { id: 'm-1', season_id: 's-2' },
      { id: 'm-old', season_id: 's-1' },
    ],
    rows: [
      row('m-1', 'map-1', 200),
      row('m-1', 'map-2', 220),
      row('m-1', 'map-3', 240),
      row('m-old', 'map-old', 100),
    ],
  }
  const by = await facts(true)
  expect(by.get('now')).toMatchObject({
    season: { acs: 220, kd: 1.5, maps: 3 },
    allTime: { acs: 201, kd: 1.05, maps: 40 },
    agents: ['Omen', 'Jett'],
    mainAgent: 'Omen',
  })
  expect(by.get('old')).toMatchObject({
    season: null,
    allTime: null,
    agents: [],
    mainAgent: 'Viper',
  })
  expect(by.get('pending')).toMatchObject({ agents: [], mainAgent: null })
})

it('loadRoster lists who can play, captain first, and never estimates a rating', async () => {
  const spot = (id: number, profile_id: string | null, role: string, extra = {}) => ({
    id,
    team_id: 't-1',
    profile_id,
    player_name: `Slot ${id}`,
    role,
    ...extra,
  })
  seed(PAST, {
    team_memberships: [
      spot(1, 'now', 'player'),
      spot(2, 'old', 'captain'),
      spot(3, null, 'substitute'),
      spot(4, 'pending', 'coach'),
      spot(5, null, 'player', { left_at: '2026-12-02' }),
      spot(6, null, 'player', { team_id: 't-2' }),
    ],
  })
  const roster = await loadRoster('t-1', await loadSeasonRules(NOW), { withStats: false })
  expect(roster.map((p) => [p.id, p.name, p.rating])).toEqual([
    ['2', 'old', null],
    ['1', 'now', 18.7],
    ['3', 'Slot 3', null],
  ])
  expect(roster[0]).not.toHaveProperty('login')
})
