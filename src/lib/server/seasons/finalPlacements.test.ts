import { beforeEach, describe, expect, it, vi } from 'vitest'
import { standardDoubleElim8Template, type PickemMatch } from '#lib/pickems.ts'

const state = vi.hoisted(() => ({
  season: {} as Record<string, unknown>,
  teams: [] as Array<{ id: string; status: string }>,
  winners: {} as Record<string, string>,
}))

vi.mock('#lib/supabase/admin.ts', () => {
  const query = (table: string) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: table === 'seasons' ? state.season : null }),
      then: (done: (value: unknown) => unknown) =>
        Promise.resolve({ data: table === 'teams' ? state.teams : [] }).then(done),
    }
    return builder
  }
  return { supabaseAdmin: { from: query } }
})
vi.mock('#lib/server/teams/queued.ts', () => ({ loadQueuedTeams: async () => new Set() }))
vi.mock('#lib/server/leaderboard/ranks.ts', () => ({
  getSeasonStandingsRanks: async () =>
    Object.fromEntries(state.teams.map((team, i) => [team.id, i + 1])),
}))
vi.mock('#lib/server/pickems.ts', () => ({
  getPublishedPickemContextBySeasonId: async () => ({
    event: {
      format: 'bracket',
      seeds: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ seed: n, teamId: `t${n}` })),
    },
    matches: standardDoubleElim8Template().map((match): PickemMatch => ({
      ...match,
      actualWinnerId: state.winners[match.slotKey] ?? null,
    })),
  }),
  getPickemResults: async () => ({ linkedResults: {} }),
}))

const { publicDataCache } = await import('#lib/server/cache.ts')
const { invalidateFinalPlacements, loadTeamPlayoffResult } = await import('./finalPlacements')

const upToLowerFinal = {
  ub_qf_1: 't1',
  ub_qf_2: 't4',
  ub_qf_3: 't2',
  ub_qf_4: 't3',
  ub_sf_1: 't1',
  ub_sf_2: 't2',
  lb_r1_1: 't8',
  lb_r1_2: 't7',
  lb_r2_1: 't3',
  lb_r2_2: 't7',
  lb_r3: 't7',
}

const label = async (teamId: string) =>
  (await loadTeamPlayoffResult('season', teamId))?.label ?? null

beforeEach(() => {
  publicDataCache.clear()
  invalidateFinalPlacements()
  state.season = { id: 'season', code: 'test', metadata: null, winner_team_id: null }
  state.teams = Array.from({ length: 10 }, (_, i) => ({ id: `t${i + 1}`, status: 'active' }))
  state.winners = {}
})

describe('loadTeamPlayoffResult', () => {
  it('has nothing to show before the first playoff result', async () => {
    expect(await label('t1')).toBeNull()
  })

  it('follows the bracket while the playoffs are on', async () => {
    state.winners = upToLowerFinal
    expect(await label('t5')).toBe('7th–8th')
    expect(await label('t3')).toBe('4th')
    expect(await label('t7')).toBe('Top 3 locked')
    expect(await label('t9')).toBeNull()
  })

  it('shows final places once the winner is recorded, only for playoff teams', async () => {
    state.winners = { ...upToLowerFinal, ub_final: 't1', lb_final: 't7', grand_final: 't7' }
    Object.assign(state.season, {
      winner_team_id: 't7',
      runner_up_team_id: 't1',
      third_place_team_id: 't2',
    })
    expect(await loadTeamPlayoffResult('season', 't7')).toEqual({
      label: 'Champion',
      champion: true,
    })
    expect(await label('t1')).toBe('2nd')
    expect(await label('t2')).toBe('3rd')
    // 9th in the regular season and out of the bracket: a finish, not a playoff result.
    expect(await label('t9')).toBeNull()
  })
})
