import { describe, expect, it } from 'vitest'

import { grudgeSides, predictedGrudgeSlot } from './grudge-picks'
import { buildRollingSlots, scoreRolling, type RollingMatch } from './rolling-pickems'
import { emptySeasonSchedule } from './seasons/schedule'
import { buildStageBrackets, type StageMatchInput } from './seasons/stage-brackets'

const match = (
  id: string,
  designation: string,
  teamAId: string,
  teamBId: string,
  winnerId: string | null = null
): StageMatchInput => ({
  id,
  designation,
  status: winnerId ? 'completed' : 'scheduled',
  teamAId,
  teamBId,
  scoreA: null,
  scoreB: null,
  winnerId,
  at: null,
  forfeit: false,
  roundsA: null,
  roundsB: null,
})
const opening = [
  match('r1', '5-8 Swiss R1', 'a', 'd', 'a'),
  match('r2', '5-8 Swiss R1', 'b', 'c', 'b'),
]
const low = match('low', '5-8 Swiss R2', 'c', 'd')
const final = match('final', 'LCQ Final', 'x', 'y')
const brackets = (matches: StageMatchInput[]) =>
  buildStageBrackets([...opening, ...matches], { teamCount: 24, all: true })

describe('the predicted Grudge Match', () => {
  it('pairs the team picked to go 0-2 with the picked LCQ winner', () => {
    const slot = predictedGrudgeSlot(brackets([low, final]), { m_low: 'c', m_final: 'y' })
    expect(slot).toMatchObject({ key: 'grudge', teamAId: 'd', teamBId: 'y', state: 'open' })
  })

  it('takes no picks until both sides are filled', () => {
    expect(predictedGrudgeSlot(brackets([low, final]), { m_low: 'c' })).toBeNull()
    expect(predictedGrudgeSlot(brackets([final]), { m_final: 'x' })).toBeNull()
  })

  it('uses the real result over the pick once a side is decided', () => {
    const played = match('low', '5-8 Swiss R2', 'c', 'd', 'd')
    expect(grudgeSides(brackets([played, final]), { m_low: 'c', m_final: 'x' })).toEqual({
      swiss: { teamId: 'c', predicted: false },
      lcq: { teamId: 'x', predicted: true },
    })
  })

  it('gives way to the real match once it is posted', () => {
    const posted = brackets([low, final, match('g', 'Grudge Match', 'c', 'x')])
    expect(grudgeSides(posted, { m_low: 'c', m_final: 'y' })).toBeNull()
  })
})

it('scores a pick made before the Grudge Match was posted', () => {
  const played: RollingMatch = {
    id: 'g',
    status: 'completed',
    stage: 'playoffs',
    bracket: 'grudge',
    outOfGroup: false,
    noShow: false,
    teamAId: 'd',
    teamBId: 'y',
    winnerId: 'y',
    scheduledAt: '2027-03-17T01:00:00Z',
    startedAt: null,
    endedAt: null,
    createdAt: '2027-03-14T00:00:00Z',
  }
  const slots = buildRollingSlots([], [played], {
    schedule: emptySeasonSchedule(),
    seasonStartsOn: null,
    now: Date.parse('2027-03-18T00:00:00Z'),
  })
  const pick = (team: string) => ({
    picks: { grudge: team },
    pickedAt: { grudge: '2027-03-10T00:00:00Z' },
  })
  expect(scoreRolling(slots, pick('y')).score).toBe(1)
  expect(scoreRolling(slots, pick('d')).score).toBe(0)
  // Predicted a team that never got there.
  expect(scoreRolling(slots, pick('x'))).toEqual({ score: 0, decided: 0 })
})
