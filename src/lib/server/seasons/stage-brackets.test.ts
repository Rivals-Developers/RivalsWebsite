import { describe, expect, it } from 'vitest'
import { toStageMatch } from './stage-brackets'

const row = {
  id: 'm1',
  designation: '1-4 Swiss R1',
  status: 'completed',
  team_a_id: 'a',
  team_b_id: 'b',
  team_a_score: 2,
  team_b_score: 0,
  winner_team_id: 'a',
  scheduled_at: null,
  ended_at: '2027-03-01T03:00:00Z',
  forfeit: null,
}
const map = (a: number | null, b: number | null, is_voided = false) => ({
  team_a_rounds: a,
  team_b_rounds: b,
  is_voided,
})

describe('toStageMatch', () => {
  it('adds up the rounds of the maps that count', () => {
    const match = toStageMatch({ ...row, match_maps: [map(13, 5), map(13, 11), map(0, 13, true)] })
    expect(match).toMatchObject({ roundsA: 26, roundsB: 16, at: '2027-03-01T03:00:00Z' })
  })

  it('leaves the rounds unknown rather than counting a missing map as 0-0', () => {
    for (const match_maps of [null, [], [map(13, 5), map(null, null)]])
      expect(toStageMatch({ ...row, match_maps })).toMatchObject({ roundsA: null, roundsB: null })
  })
})
