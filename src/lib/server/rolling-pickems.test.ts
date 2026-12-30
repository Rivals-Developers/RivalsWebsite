import { beforeEach, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[]>,
  saved: [] as unknown[],
}))

// The real query builder over a stubbed fetch.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input, init) => {
        const table = new URL(String(input)).pathname.split('/').at(-1)!
        if (table === 'save_pickem_pick') {
          http.saved.push(JSON.parse(String(init?.body)))
          return Response.json({ picks: { ab: 'a' }, picked_at: { ab: 'now' } })
        }
        const rows = http.tables[table] ?? []
        const single = new Headers(init?.headers).get('accept')?.includes('pgrst.object')
        return Response.json(single ? rows[0] : rows)
      },
    },
  }),
}))

import { getPickemContextBySeasonId } from './pickems'
import { planRollingFixtures } from './rolling-fixtures'
import { loadMissingPickers, saveRollingPick } from './rolling-pickems'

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

beforeEach(() => {
  http.saved = []
  http.tables = {
    seasons: [{ id: 's1', code: 's5', name: 'S5', starts_on: null, metadata: {} }],
    pickem_events: [event()],
    teams: [],
    matches: [match()],
    team_memberships: [],
    pickem_submissions: [
      entry('picked', { ab: 'a' }),
      entry('missing', { other: 'a' }),
      entry('quit', {}),
    ],
  }
})

it('finds players who have not picked a match, leaving out people with no picks at all', async () => {
  expect(await loadMissingPickers('s1', 'm1')).toEqual({
    seasonCode: 's5',
    view: 'weekly',
    profileIds: ['missing'],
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
  expect(await loadMissingPickers('s1', 'm1')).toMatchObject({ view: 'lcq' })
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

it('saves an open pick, and refuses one on a match that just started', async () => {
  const pick = { seasonId: 's1', profileId: 'p1', slotKey: 'ab', teamId: 'a' }
  await expect(saveRollingPick(pick)).resolves.toEqual({
    picks: { ab: 'a' },
    pickedAt: { ab: 'now' },
  })
  expect(http.saved).toMatchObject([{ p_slot_key: 'ab', p_team_id: 'a', p_kind: 'matchups' }])

  http.tables.matches = [match({ status: 'live' })]
  await expect(saveRollingPick(pick)).rejects.toMatchObject({ status: 400 })
  expect(http.saved).toHaveLength(1)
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
