import { beforeEach, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ picks: {} as Record<string, string>, rpc: vi.fn() }))

vi.mock('#lib/supabase/admin.ts', () => {
  const query = (data: unknown) => {
    const q: Record<string, unknown> = {
      maybeSingle: async () => ({ data, error: null }),
      then: (done: (r: unknown) => unknown) => done({ data: [], error: null }),
    }
    for (const step of ['select', 'eq', 'is']) q[step] = () => q
    return q
  }
  return {
    supabaseAdmin: { from: () => query({ payload: { picks: db.picks } }), rpc: db.rpc },
  }
})
vi.mock('#lib/server/pickems.ts', () => ({
  getPickemContextBySeasonId: async () => ({
    event: { id: 'e1', seasonId: 's1', format: 'matchups', status: 'open', rolling: {} },
  }),
}))
vi.mock('#lib/server/rolling-fixtures.ts', () => ({ loadRollingSlots: async () => [] }))
vi.mock('#lib/server/seasons/stage-brackets.ts', async () => {
  const { buildStageBrackets } = await import('#lib/seasons/stage-brackets.ts')
  const match = (id: string, designation: string, a: string, b: string, won: string | null) => ({
    id,
    designation,
    status: won ? 'completed' : 'scheduled',
    teamAId: a,
    teamBId: b,
    scoreA: null,
    scoreB: null,
    winnerId: won,
    at: null,
    forfeit: false,
    roundsA: null,
    roundsB: null,
  })
  const matches = [
    match('r1', '5-8 Swiss R1', 'a', 'd', 'a'),
    match('r2', '5-8 Swiss R1', 'b', 'c', 'b'),
    match('low', '5-8 Swiss R2', 'c', 'd', null),
    match('final', 'LCQ Final', 'x', 'y', null),
  ]
  const brackets = buildStageBrackets(matches, { teamCount: 24, all: true })
  return { loadPickemStages: async () => ({ brackets, teams: {} }) }
})

import { saveRollingPick } from './rolling-pickems'

const save = (teamId: string) =>
  saveRollingPick({ seasonId: 's1', profileId: 'p1', slotKey: 'grudge', teamId })

beforeEach(() => {
  db.picks = { m_low: 'c', m_final: 'y' }
  db.rpc.mockReset().mockResolvedValue({ data: {}, error: null })
})

it('saves a Grudge Match pick between the two teams the saved picks lead to', async () => {
  await save('d')
  expect(db.rpc.mock.calls[0]![1]).toMatchObject({ p_slot_key: 'grudge', p_team_id: 'd' })
  await expect(save('x')).rejects.toMatchObject({ status: 400 })
  expect(db.rpc).toHaveBeenCalledTimes(1)
})

it('refuses one before both feeding matches are picked', async () => {
  db.picks = { m_low: 'c' }
  await expect(save('d')).rejects.toMatchObject({ status: 400 })
  expect(db.rpc).not.toHaveBeenCalled()
})
