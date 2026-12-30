import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  saved: [] as unknown[],
  /** Whose predictions were deleted. */
  dropped: [] as Array<string | null>,
  /** What the database says to a prediction. */
  accept: true,
}))

// The real query builder over a stubbed fetch.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input))
        const table = url.pathname.split('/').at(-1)!
        if (init?.method === 'DELETE') {
          http.dropped.push(url.searchParams.get('profile_id'))
          return new Response(null, { status: 204 })
        }
        if (table.startsWith('save_')) http.saved.push(JSON.parse(String(init?.body)))
        if (table === 'save_match_prediction') return Response.json(http.accept)
        if (table === 'save_pickem_pick') {
          return Response.json({ picks: { ab: 'a' }, picked_at: { ab: 'now' } })
        }
        const rows = http.tables[table] ?? []
        const single = new Headers(init?.headers).get('accept')?.includes('pgrst.object')
        return Response.json(single ? rows[0] : rows)
      },
    },
  }),
}))

import { clearPageCaches } from './cache'
import { getPickemContextBySeasonId } from './pickems'
import { planRollingFixtures } from './rolling-fixtures'
import {
  dropOverspentPredictions,
  loadMissingPickers,
  loadMatchOdds,
  savePrediction,
} from './predictions'
import { listRollingSubmissions, saveRollingPick } from './rolling-pickems'

const entry = (id: string, picks: Record<string, string>) => ({
  id: `sub-${id}`,
  profile_id: id,
  created_at: '2026-01-01T00:00:00Z',
  payload: { picks, picked_at: {} },
  profiles: { display_name: id },
})
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const match = (over: Record<string, unknown> = {}) => ({
  id: 'm1',
  status: 'scheduled',
  stage: 'regular',
  team_a_id: 'a',
  team_b_id: 'b',
  scheduled_at: inHours(5),
  created_at: inHours(-1),
  ...over,
})
const event = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  season_id: 's1',
  format: 'matchups',
  title: '',
  status: 'open',
  lock_at: null,
  config: { rolling: { sisters: [['A', 'B']] } },
  pickem_matches: [
    { slot_key: 'ab', group_key: 'A vs B', sort_order: 0, team_a_id: 'a', team_b_id: 'b' },
  ],
  ...over,
})

const placed = (profile: string, slot: string, team: string, points: number, hours = -100) => ({
  id: `${profile}-${slot}`,
  profile_id: profile,
  slot_key: slot,
  team_id: team,
  points,
  placed_at: inHours(hours),
  profiles: { display_name: profile },
})

beforeEach(() => {
  http.saved = []
  http.dropped = []
  http.accept = true
  http.tables = {
    seasons: [{ id: 's1', code: 's5', name: 'S5', starts_on: null, metadata: {} }],
    pickem_events: [event()],
    teams: [],
    matches: [match()],
    team_memberships: [],
    match_predictions: [placed('predicted', 'ab', 'a', 50), placed('elsewhere', 'other', 'a', 50)],
    pickem_submissions: [
      entry('picked', { ab: 'a' }),
      entry('missing', { other: 'a' }),
      entry('quit', {}),
    ],
  }
})

it('finds who has nothing on a match, leaving out people who never took part', async () => {
  expect(await loadMissingPickers('s1', 'm1')).toEqual({
    seasonCode: 's5',
    stage: null,
    // An old pick on a regular season match is not a prediction.
    profileIds: ['picked', 'missing', 'elsewhere'],
  })
})

it('takes picks on a stage match, and points reminders at its bracket', async () => {
  http.tables.seasons = [
    {
      id: 's1',
      code: 's5',
      name: 'S5',
      starts_on: null,
      metadata: { groups: ['A', 'B', 'C', 'D'] },
    },
  ]
  // The same two teams as the regular season fixture, which must stay a separate pick.
  http.tables.matches = [match({ stage: 'playoffs', designation: 'LCQ Quarterfinal 1' })]
  expect(await loadMissingPickers('s1', 'm1')).toMatchObject({ stage: 'lcq' })
  await saveRollingPick({ seasonId: 's1', profileId: 'p', slotKey: 'm_m1', teamId: 'a' })
  expect(http.saved).toMatchObject([{ p_slot_key: 'm_m1', p_team_id: 'a', p_kind: 'matchups' }])
})

it('asks nobody about a match that started, scores nothing or belongs to a closed pick’em', async () => {
  http.tables.matches = [match({ scheduled_at: inHours(-1) })]
  expect(await loadMissingPickers('s1', 'm1')).toBeNull()
  // A free schedule match added five hours before its start.
  http.tables.matches = [match({ out_of_group: 'true' })]
  expect(await loadMissingPickers('s1', 'm1')).toBeNull()
  http.tables.matches = [match()]
  http.tables.pickem_events = [event({ status: 'locked' })]
  expect(await loadMissingPickers('s1', 'm1')).toBeNull()
})

it('no longer takes one-point picks on a regular season match', async () => {
  const pick = { seasonId: 's1', profileId: 'p1', slotKey: 'ab', teamId: 'a' }
  await expect(saveRollingPick(pick)).rejects.toMatchObject({ status: 400 })
  expect(http.saved).toEqual([])
})

it('leaves old regular season picks out of the season total', async () => {
  const ctx = await getPickemContextBySeasonId('s1', 'matchups')
  expect(await listRollingSubmissions(ctx)).toEqual([])
})

describe('saving a prediction', () => {
  const input = { seasonId: 's1', profileId: 'p1', slotKey: 'ab', teamId: 'a', points: 200 }

  it('sends the budget and the settled matchups, and returns the new pool', async () => {
    http.tables.pickem_events = [
      event({
        pickem_matches: ['ab', 'cd'].map((key) => ({
          slot_key: key,
          group_key: '',
          sort_order: 0,
          team_a_id: key[0],
          team_b_id: key[1],
        })),
      }),
    ]
    http.tables.matches = [
      match(),
      match({
        id: 'm2',
        team_a_id: 'c',
        team_b_id: 'd',
        status: 'completed',
        winner_team_id: 'c',
        scheduled_at: inHours(-5),
      }),
    ]
    http.tables.match_predictions = [placed('p1', 'cd', 'd', 300), placed('p2', 'ab', 'b', 100)]
    const saved = await savePrediction(input)
    expect(http.saved).toMatchObject([{ p_points: 200, p_budget: 700, p_settled: ['cd'] }])
    expect(saved).toMatchObject({
      prediction: { slotKey: 'ab', teamId: 'a', points: 200 },
      pool: { a: 200, b: 100, players: 2 },
    })
  })

  it('refuses more points than are left, and what the database turns down', async () => {
    await expect(savePrediction({ ...input, points: 1001 })).rejects.toMatchObject({ status: 400 })
    expect(http.saved).toEqual([])
    http.accept = false
    await expect(savePrediction(input)).rejects.toMatchObject({ status: 400 })
  })

  it('refuses a match that started', async () => {
    http.tables.matches = [match({ status: 'live' })]
    await expect(savePrediction(input)).rejects.toMatchObject({ status: 400 })
    expect(http.saved).toEqual([])
  })
})

describe('a repost taking over predictions', () => {
  const repost = (over: Record<string, unknown> = {}) =>
    match({
      id: 'new',
      season_id: 's1',
      out_of_group: 'true',
      carried_from: { match_id: 'old', created_at: inHours(-100), designation: null },
      ...over,
    })
  beforeEach(() => {
    http.tables.match_predictions = [
      placed('kept', 'm_old', 'a', 600),
      placed('kept', 'ab', 'a', 400),
      placed('spent', 'm_old', 'a', 600),
      placed('spent', 'ab', 'a', 500),
      placed('broke', 'ab', 'a', 1100),
    ]
  })

  it('drops only what people can no longer afford', async () => {
    http.tables.matches = [repost()]
    await dropOverspentPredictions('new')
    expect(http.dropped).toEqual(['eq.spent'])
  })

  it('does not count a win on the repost itself', async () => {
    http.tables.matches = [
      repost({ status: 'completed', winner_team_id: 'a', scheduled_at: inHours(-5) }),
    ]
    await dropOverspentPredictions('new')
    expect(http.dropped).toEqual(['eq.spent'])
  })

  it('leaves other matches alone, unless they were cancelled and are back', async () => {
    http.tables.matches = [repost({ id: 'old', carried_from: null })]
    await dropOverspentPredictions('old')
    expect(http.dropped).toEqual([])
    await dropOverspentPredictions('old', { reinstated: true })
    expect(http.dropped).toEqual(['eq.spent'])
  })
})

it('gives odds by match and team, and none when they can’t be read', async () => {
  clearPageCaches()
  expect((await loadMatchOdds()).m1).toMatchObject({
    points: 50,
    players: 1,
    open: true,
    teams: { a: { multiplier: 250 / 150 }, b: { multiplier: 2.5 } },
  })
  clearPageCaches()
  http.tables.pickem_events = []
  expect(await loadMatchOdds()).toEqual({})
})

it('keeps a started matchup when its team leaves the group, and drops the unplayed ones', async () => {
  const team = (id: string, group: string | null) => ({
    id,
    name: id,
    status: 'active',
    metadata: { group },
  })
  const row = (key: string, a: string, b: string) => ({
    slot_key: key,
    group_key: 'A vs B',
    sort_order: 0,
    team_a_id: a,
    team_b_id: b,
  })
  http.tables.seasons = [{ id: 's1', code: 's5', name: 'S5', metadata: { groups: ['A', 'B'] } }]
  // `a` left; `x` took its place.
  http.tables.teams = [team('a', null), team('x', 'A'), team('b', 'B'), team('c', 'B')]
  http.tables.pickem_events = [
    event({ pickem_matches: [row('rs_a_b', 'a', 'b'), row('rs_a_c', 'a', 'c')] }),
  ]
  http.tables.matches = [match({ status: 'completed', winner_team_id: 'a' })]

  const existing = await getPickemContextBySeasonId('s1', 'matchups')
  const plan = await planRollingFixtures(existing, { sisters: [['A', 'B']] }, 'open')
  expect(plan.fixtures.map((f) => f.slotKey)).toEqual(['rs_b_x', 'rs_c_x', 'rs_a_b'])
})
