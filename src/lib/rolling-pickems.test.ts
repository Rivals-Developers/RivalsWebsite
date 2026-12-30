import { describe, expect, it } from 'vitest'

import {
  buildRollingSlots,
  buildSisterFixtures,
  fixtureKey,
  normalizeRollingPayload,
  normalizeSisterPairs,
  rollingPickProblem,
  rollingPickResult,
  scoreRolling,
  type RollingMatch,
} from './rolling-pickems'
import { emptySeasonSchedule } from './seasons/schedule'

const NOW = Date.parse('2027-02-10T18:00:00Z')
const schedule = emptySeasonSchedule()
schedule.stages.regular = { startsOn: '2027-01-04', endsOn: '2027-02-28' }

const teams = ['a1', 'a2', 'b1', 'b2', 'c1', 'd1'].map((id) => ({
  id,
  name: id,
  group: id[0]!.toUpperCase(),
}))
const fixtures = buildSisterFixtures(teams, [
  ['A', 'B'],
  ['C', 'D'],
])
const A1B1 = fixtureKey('a1', 'b1')

const match = (over: Partial<RollingMatch> = {}): RollingMatch => ({
  id: 'm1',
  status: 'scheduled',
  stage: null,
  outOfGroup: false,
  noShow: false,
  teamAId: 'b1',
  teamBId: 'a1',
  winnerId: null,
  scheduledAt: '2027-02-12T02:00:00Z',
  startedAt: null,
  endedAt: null,
  createdAt: '2027-02-01T00:00:00Z',
  ...over,
})
const build = (matches: RollingMatch[], closed = false) =>
  buildRollingSlots(fixtures, matches, { schedule, seasonStartsOn: null, now: NOW, closed })
const slotOf = (matches: RollingMatch[], key = A1B1) => build(matches).find((s) => s.key === key)!
const played = (over: Partial<RollingMatch> = {}) =>
  match({
    status: 'completed',
    winnerId: 'a1',
    scheduledAt: '2027-02-05T02:00:00Z',
    startedAt: '2027-02-05T02:10:00Z',
    endedAt: '2027-02-05T05:00:00Z',
    ...over,
  })
const pick = (key: string, team: string, at = '2027-01-10T00:00:00Z') =>
  normalizeRollingPayload({ picks: { [key]: team }, picked_at: { [key]: at } })

describe('fixtures', () => {
  it('pairs every team with every team of its sister group', () => {
    const teams24 = ['A', 'B', 'C', 'D'].flatMap((group) =>
      Array.from({ length: 6 }, (_, i) => ({ id: `${group}${i}`, name: `${group}${i}`, group }))
    )
    const all = buildSisterFixtures(teams24, [
      ['A', 'C'],
      ['B', 'D'],
    ])
    expect(all).toHaveLength(72)
    expect(new Set(all.map((f) => f.slotKey)).size).toBe(72)
    expect(all.filter((f) => f.teamAId === 'A0' || f.teamBId === 'A0')).toHaveLength(6)
  })

  it('keeps the key when the sides swap', () => {
    expect(fixtureKey('x', 'y')).toBe(fixtureKey('y', 'x'))
  })

  it('drops pairs that reuse a group, repeat it or name an unknown one', () => {
    const groups = ['A', 'B', 'C', 'D']
    expect(
      normalizeSisterPairs([['A', 'B'], ['B', 'C'], ['C', 'C'], ['D', 'Z'], 'x'], groups)
    ).toEqual([['A', 'B']])
  })
})

describe('locking', () => {
  it('is open with no match, or a match with no time', () => {
    expect(slotOf([])).toMatchObject({ state: 'open', matchId: null, startAt: null })
    expect(slotOf([match({ scheduledAt: null })])).toMatchObject({ state: 'open', matchId: 'm1' })
  })

  it('locks at the scheduled time, and reopens when the match is postponed', () => {
    expect(slotOf([match()]).state).toBe('open')
    expect(slotOf([match({ scheduledAt: new Date(NOW).toISOString() })]).state).toBe('locked')
    expect(slotOf([match({ scheduledAt: null })]).state).toBe('open')
  })

  it('locks a live match whatever its time, and everything once the pick’em is closed', () => {
    expect(slotOf([match({ status: 'live' })]).state).toBe('locked')
    expect(build([match()], true).every((s) => s.state === 'locked')).toBe(true)
  })

  it('goes back to the matchup when the match is cancelled', () => {
    expect(slotOf([match({ status: 'cancelled' })])).toMatchObject({ state: 'open', matchId: null })
  })

  it('scores nobody on a no-show or a match without a winner', () => {
    expect(slotOf([played({ noShow: true })])).toMatchObject({ state: 'void', winnerId: null })
    expect(slotOf([played({ winnerId: null })]).state).toBe('void')
  })
})

describe('which matches are in', () => {
  it('treats out-of-group games and extra games as free schedule matches', () => {
    const slots = build([
      match(),
      match({ id: 'm2', outOfGroup: true }),
      match({ id: 'm3', teamAId: 'a1', teamBId: 'c1' }),
    ])
    expect(slots.filter((s) => s.kind === 'free').map((s) => s.key)).toEqual(['m_m2', 'm_m3'])
    expect(slots.find((s) => s.key === A1B1)!.matchId).toBe('m1')
  })

  it('leaves out other stages, and unfiled matches after the regular season', () => {
    const later = '2027-03-03T02:00:00Z'
    const slots = build([
      match({ stage: 'playoffs' }),
      match({ id: 'm2', scheduledAt: later }),
      match({ id: 'm3', scheduledAt: later, teamBId: 'c1' }),
    ])
    expect(slots.every((s) => s.matchId === null)).toBe(true)
    // An admin can still file a makeup match under the regular season.
    expect(slotOf([match({ scheduledAt: later, stage: 'regular' })]).matchId).toBe('m1')
  })

  it('counts a free schedule match only with 24 hours of notice', () => {
    const free = (createdAt: string) =>
      slotOf([match({ outOfGroup: true, createdAt })], 'm_m1').counts
    expect(free('2027-02-11T02:00:00Z')).toBe(true)
    expect(free('2027-02-11T02:00:01Z')).toBe(false)
    // An assigned matchup was open all along.
    expect(slotOf([match({ createdAt: '2027-02-12T01:59:00Z' })]).counts).toBe(true)
  })

  it('gives a repost the slot and the notice of the match it replaced', () => {
    const from = { matchId: 'm1', createdAt: '2027-02-01T00:00:00Z', bracket: null }
    const repost = match({
      id: 'm2',
      outOfGroup: true,
      createdAt: '2027-02-11T20:00:00Z',
      carriedFrom: from,
    })
    const keys = (matches: RollingMatch[]) =>
      build(matches)
        .filter((s) => s.kind !== 'assigned')
        .map((s) => s.key)
    const original = match({ outOfGroup: true, status: 'cancelled' })
    expect(slotOf([original, repost], 'm_m1')).toMatchObject({ matchId: 'm2', counts: true })
    // The original is back, or another match has its slot already.
    expect(keys([{ ...original, status: 'scheduled' }, repost])).toEqual(['m_m1', 'm_m2'])
    expect(keys([repost, { ...repost, id: 'm3' }])).toEqual(['m_m1', 'm_m3'])
    // Swiss and LCQ picks stay within their stage.
    const lcq = match({ ...repost, stage: 'playoffs', bracket: 'lcq' })
    expect(keys([lcq])).toEqual(['m_m2'])
    expect(keys([{ ...lcq, carriedFrom: { ...from, bracket: 'lcq' } }])).toEqual(['m_m1'])
  })
})

describe('scoring', () => {
  it('scores a correct pick made before the start', () => {
    const slots = build([played()])
    expect(scoreRolling(slots, pick(A1B1, 'a1'))).toEqual({ score: 1, decided: 1 })
    expect(scoreRolling(slots, pick(A1B1, 'b1'))).toEqual({ score: 0, decided: 1 })
    expect(scoreRolling(slots, pick('other', 'a1'))).toEqual({ score: 0, decided: 0 })
  })

  it('ignores a pick saved after the match really started', () => {
    // Played a day before its scheduled time.
    const early = slotOf([played({ startedAt: '2027-02-04T02:00:00Z' })])
    expect(rollingPickResult(early, pick(A1B1, 'a1', '2027-02-04T03:00:00Z'))).toBe('late')
    expect(rollingPickResult(early, pick(A1B1, 'a1', '2027-02-04T01:00:00Z'))).toBe('correct')
  })

  it('does not trust a pick with no time', () => {
    const slot = slotOf([played()])
    expect(rollingPickResult(slot, normalizeRollingPayload({ picks: { [A1B1]: 'a1' } }))).toBe(
      'late'
    )
  })

  it('puts a match in the Central week it was played', () => {
    // Weeks end on Sunday: 11 PM Central on Sunday Feb 7 is already Monday in UTC.
    const at = (startedAt: string) =>
      slotOf([played({ scheduledAt: startedAt, startedAt, endedAt: null })]).week
    expect(at('2027-02-08T05:00:00Z')).toBe(5)
    expect(at('2027-02-08T07:00:00Z')).toBe(6)
  })
})

describe('making picks', () => {
  const open = slotOf([])
  it('accepts either team, or clearing', () => {
    expect(rollingPickProblem(open, 'a1', [])).toBeNull()
    expect(rollingPickProblem(open, null, [])).toBeNull()
  })
  it('refuses a started match, another team, and betting against your own', () => {
    expect(rollingPickProblem(undefined, 'a1', [])).toMatch(/part of/)
    expect(rollingPickProblem(slotOf([played()]), 'a1', [])).toMatch(/locked/)
    expect(rollingPickProblem(open, 'c1', [])).toMatch(/one of the two/)
    expect(rollingPickProblem(open, 'b1', ['a1'])).toMatch(/own team/)
    expect(rollingPickProblem(open, 'a1', ['a1'])).toBeNull()
  })
})

describe('stage matches', () => {
  it('get their own slot, count without notice and have no week', () => {
    const lcq = played({ stage: 'playoffs', bracket: 'lcq', createdAt: '2027-02-05T01:00:00Z' })
    const slots = build([lcq])
    expect(slots.find((s) => s.key === A1B1)).toMatchObject({ matchId: null, state: 'open' })
    const slot = slots.find((s) => s.kind === 'stage')!
    expect(slot).toMatchObject({ key: 'm_m1', groupKey: 'lcq', counts: true, week: null })
    expect(scoreRolling(slots, pick('m_m1', 'a1'))).toEqual({ score: 1, decided: 1 })
  })
})
