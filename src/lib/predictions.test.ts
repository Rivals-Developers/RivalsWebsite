import { describe, expect, it } from 'vitest'

import {
  buildPools,
  multiplier,
  pointsGiven,
  predictionProblem,
  rankPredictions,
  settle,
  walletOf,
  type Prediction,
} from './predictions'
import type { RollingSlot } from './rolling-pickems'
import { emptySeasonSchedule } from './seasons/schedule'

const slot = (over: Partial<RollingSlot> = {}): RollingSlot => ({
  key: 'ab',
  kind: 'assigned',
  groupKey: '',
  teamAId: 'a',
  teamBId: 'b',
  matchId: 'm1',
  scheduledAt: null,
  startAt: '2027-02-05T02:00:00Z',
  state: 'open',
  winnerId: null,
  counts: true,
  week: null,
  ...over,
})
const final = (over: Partial<RollingSlot> = {}) => slot({ state: 'final', winnerId: 'a', ...over })
const on = (teamId: string, points: number, over: Partial<Prediction> = {}): Prediction => ({
  slotKey: 'ab',
  teamId,
  points,
  placedAt: '2027-02-01T00:00:00Z',
  ...over,
})

describe('odds', () => {
  it('pays 2x on an untouched match, and more on the side with fewer points', () => {
    const none = { a: 0, b: 0, players: 0 }
    expect([multiplier(none, 'a'), multiplier(none, 'b')]).toEqual([2, 2])
    const pool = buildPools([slot()], [on('a', 700), on('b', 100)]).ab!
    expect(pool).toEqual({ a: 700, b: 100, players: 2 })
    expect([multiplier(pool, 'a'), multiplier(pool, 'b')]).toEqual([1.25, 5])
  })

  it('always pays a winner something, even when everyone agrees', () => {
    const pool = buildPools([slot()], [on('a', 100_000)]).ab!
    expect(multiplier(pool, 'a')).toBeGreaterThan(1)
  })
})

describe('settling', () => {
  const placed = [on('a', 700), on('b', 100)]
  const pool = buildPools([final()], placed).ab

  it('pays the winner by the odds and takes the loser’s points', () => {
    expect(settle(final(), placed[0]!, pool)).toEqual({ result: 'won', returned: 875 })
    expect(settle(final(), placed[1]!, pool)).toEqual({ result: 'lost', returned: 0 })
  })

  it('never pays out more than the pool and the house put in', () => {
    const crowd = [on('a', 333), on('a', 1), on('a', 77), on('b', 910)]
    const shared = buildPools([final()], crowd).ab!
    const paid = crowd.reduce((sum, p) => sum + settle(final(), p, shared).returned, 0)
    expect(paid).toBeLessThanOrEqual(shared.a + shared.b + 200)
  })

  it('returns points from a void or vanished match, a late save or a match added too late', () => {
    const late = on('a', 50, { placedAt: '2027-02-05T02:00:00Z' })
    const back = { result: 'refunded', returned: 50 }
    expect(settle(slot({ state: 'void' }), on('a', 50))).toEqual(back)
    expect(settle(undefined, on('a', 50))).toEqual(back)
    expect(settle(final(), late)).toEqual(back)
    expect(settle(final({ counts: false }), on('a', 50))).toEqual(back)
    // None of them move the odds for the rest.
    expect(buildPools([final()], [late])).toEqual({})
  })
})

describe('points', () => {
  const schedule = emptySeasonSchedule()
  schedule.stages.regular = { startsOn: '2027-01-04', endsOn: '2027-01-24' }
  const given = (iso: string) => pointsGiven(schedule, null, Date.parse(iso))

  it('starts at 1,000 and adds 100 each Central week until the regular season ends', () => {
    expect(given('2026-12-20T00:00:00Z')).toBe(1000)
    // Weeks end on Sunday: 11 PM Central on Jan 10 is already Monday in UTC.
    expect(given('2027-01-11T05:00:00Z')).toBe(1000)
    expect(given('2027-01-11T07:00:00Z')).toBe(1100)
    expect(given('2027-01-20T18:00:00Z')).toBe(1200)
    expect(given('2027-06-01T18:00:00Z')).toBe(1200)
    expect(pointsGiven(emptySeasonSchedule(), null, 0)).toBe(1000)
  })

  it('counts points on unplayed matches in the total, but not as free', () => {
    const slots = [final(), slot({ key: 'cd', teamAId: 'c', teamBId: 'd' })]
    const placed = [on('b', 400), on('c', 250, { slotKey: 'cd' })]
    expect(walletOf(slots, buildPools(slots, placed), placed, 1000)).toEqual({
      available: 350,
      inPlay: 250,
      total: 600,
      won: 0,
      decided: 1,
    })
  })

  it('shares the rank on equal points', () => {
    const entry = (name: string, points: number) => ({
      user: { id: name, name },
      points,
      won: 0,
      decided: 0,
    })
    const board = rankPredictions([entry('Low', 5), entry('B', 9), entry('A', 9)])
    expect(board.map((e) => [e.user.name, e.rank])).toEqual([
      ['A', 1],
      ['B', 1],
      ['Low', 3],
    ])
  })
})

it('takes whole points that are there, on an open regular season match', () => {
  const problem = (over: Partial<RollingSlot>, team: string | null, points: number, own = ['x']) =>
    predictionProblem(slot(over), team, points, own, 500)
  expect(problem({}, 'a', 500)).toBeNull()
  expect(problem({}, null, 0)).toBeNull()
  expect(problem({}, 'a', 501)).toMatch(/500 points/)
  expect(problem({}, 'a', 0)).toMatch(/whole number/)
  expect(problem({}, 'a', 1.5)).toMatch(/whole number/)
  expect(problem({}, 'a', 10, ['b'])).toMatch(/own team/)
  expect(problem({ state: 'locked' }, null, 0)).toMatch(/locked/)
  expect(problem({ counts: false }, 'a', 10)).toMatch(/too close/)
  expect(problem({ kind: 'stage' }, 'a', 10)).toMatch(/regular season/)
  expect(predictionProblem(undefined, 'a', 10, [], 500)).toMatch(/part of/)
})
