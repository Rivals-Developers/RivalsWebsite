import { describe, expect, it } from 'vitest'

import {
  buildStageBrackets,
  chosenStage,
  currentStage,
  isPlayoffBracketMatch,
  parseStageDesignation,
  stageSlots,
  topSeedsFromSwiss,
  type StageKey,
  type StageMatchInput,
} from './stage-brackets'

let nextId = 0

/** A match with A winning 2-0 unless told otherwise. */
function match(
  designation: string,
  teamAId: string,
  teamBId: string,
  extra: Partial<StageMatchInput> = {}
): StageMatchInput {
  nextId += 1
  const id = `m${String(nextId).padStart(3, '0')}`
  return {
    id,
    designation,
    status: 'completed',
    teamAId,
    teamBId,
    scoreA: 2,
    scoreB: 0,
    winnerId: teamAId,
    at: new Date(Date.UTC(2027, 2, 1, nextId)).toISOString(),
    forfeit: false,
    roundsA: 26,
    roundsB: 10,
    ...extra,
  }
}

const upcoming = { status: 'scheduled', winnerId: null, scoreA: 0, scoreB: 0 } as const

function build(matches: StageMatchInput[], key: StageKey) {
  return buildStageBrackets(matches, { teamCount: 24 }).find((s) => s.key === key)!
}

const pairs = (stage: ReturnType<typeof build>, round: number) =>
  stage.rounds[round]!.slots.map((s) => [s.teamAId, s.teamBId])

describe('parseStageDesignation', () => {
  it.each([
    ['1-4 Swiss R1', 'swiss-1-4', 1, null, null],
    ['5–8 Swiss Round 2', 'swiss-5-8', 2, null, null],
    ['Swiss 1 to 4, Round 1 Match 2', 'swiss-1-4', 1, null, 2],
    ['LCQ Round of 16 #5', 'lcq', null, 3, 5],
    ['LCQ R16 5', 'lcq', null, 3, 5],
    ['LCQ R1 M3', 'lcq', 1, null, 3],
    ['Last Chance Qualifier Quarterfinal 3', 'lcq', null, 2, 3],
    ['LCQ SF2', 'lcq', null, 1, 2],
    ['LCQ Final (Bo3)', 'lcq', null, 0, null],
    ['Grudge Match', 'grudge', null, null, null],
  ])('reads %s', (text, stage, round, fromEnd, number) => {
    expect(parseStageDesignation(text)).toEqual({ stage, round, fromEnd, number })
  })

  it.each(['Week 3', 'Upper Quarterfinal 1', 'Swiss R1', '', null])('ignores %s', (text) => {
    expect(parseStageDesignation(text)).toBeNull()
  })
})

describe('isPlayoffBracketMatch', () => {
  it('leaves out the stages before the bracket, though they count as playoffs', () => {
    expect(isPlayoffBracketMatch('playoffs', '1-4 Swiss R1')).toBe(false)
    expect(isPlayoffBracketMatch(null, 'LCQ Quarterfinal 2')).toBe(false)
    expect(isPlayoffBracketMatch('playoffs', 'Upper Quarterfinal 1')).toBe(true)
    expect(isPlayoffBracketMatch('playoffs', null)).toBe(true)
    expect(isPlayoffBracketMatch('regular', null)).toBe(false)
  })
})

describe('buildStageBrackets', () => {
  it('returns only stages with a match, in the order they are played', () => {
    expect(buildStageBrackets([match('Week 3', 'a', 'b')], { teamCount: 24 })).toEqual([])
    const stages = buildStageBrackets(
      [
        match('Grudge Match', 'a', 'b'),
        match('LCQ Final', 'c', 'd'),
        match('1-4 Swiss R1', 'e', 'f'),
        match('5-8 Swiss R1', 'g', 'h', { status: 'cancelled' }),
      ],
      { teamCount: 24 }
    )
    expect(stages.map((s) => s.key)).toEqual(['swiss-1-4', 'lcq', 'grudge'])
  })

  it('draws every stage with TBD teams when asked for all of them', () => {
    const stages = buildStageBrackets([], { teamCount: 24, all: true })
    expect(stages.map((s) => [s.key, stageSlots(s).length])).toEqual([
      ['swiss-1-4', 4],
      ['swiss-5-8', 3],
      ['lcq', 15],
      ['grudge', 1],
    ])
    const slots = stages.flatMap(stageSlots)
    expect(slots.every((s) => !s.matchId && !s.teamAId && !s.teamBId)).toBe(true)
  })

  it('hides the default 0-0 score of a match that has not started', () => {
    const stage = build([match('Grudge Match', 'a', 'b', upcoming)], 'grudge')
    expect(stageSlots(stage)[0]).toMatchObject({ scoreA: null, scoreB: null, winnerId: null })
  })
})

describe('1-4 Swiss', () => {
  const opening = () => [match('1-4 Swiss R1', 'a', 'd'), match('1-4 Swiss R1', 'b', 'c')]

  it('keeps unknown teams as TBD', () => {
    const stage = build([match('1-4 Swiss R1', 'a', 'd', upcoming)], 'swiss-1-4')
    expect(pairs(stage, 0)).toEqual([
      ['a', 'd'],
      [null, null],
    ])
    expect(stage.outcomes.every((o) => o.teamId === null)).toBe(true)
  })

  it('pairs winners with winners and losers with losers before round 2 is posted', () => {
    const stage = build(opening(), 'swiss-1-4')
    expect(stage.rounds[1]!.slots.map((s) => s.label)).toEqual(['1–0 vs 1–0', '0–1 vs 0–1'])
    expect(pairs(stage, 1)).toEqual([
      ['a', 'b'],
      ['d', 'c'],
    ])
  })

  it('files a round 2 match under its record, also when the designation has no round', () => {
    const stage = build([...opening(), match('1-4 Swiss', 'c', 'd')], 'swiss-1-4')
    expect(pairs(stage, 1)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
    expect(stage.rounds[1]!.slots[0]!.matchId).toBeNull()
  })

  it('splits the 1-1 teams by head-to-head, whatever the rounds say', () => {
    // b beat c in round 1; c has the far better round difference.
    const stage = build(
      [
        match('1-4 Swiss R1', 'a', 'd'),
        match('1-4 Swiss R1', 'b', 'c', { roundsA: 26, roundsB: 24 }),
        match('1-4 Swiss R2', 'a', 'b'),
        match('1-4 Swiss R2', 'c', 'd', { roundsA: 26, roundsB: 0 }),
      ],
      'swiss-1-4'
    )
    expect(stage.outcomes.map((o) => [o.label, o.teamId])).toEqual([
      ['Seed 1', 'a'],
      ['Seed 2', 'b'],
      ['Seed 3', 'c'],
      ['Seed 4', 'd'],
    ])
  })

  it('then by round difference, and leaves the seeds shared when it is unknown', () => {
    const played = (roundsA: number | null) => [
      match('1-4 Swiss R1', 'a', 'd', { roundsA: 26, roundsB: 24 }),
      match('1-4 Swiss R1', 'b', 'c', { roundsA: 26, roundsB: 24 }),
      match('1-4 Swiss R2', 'a', 'b', { roundsA: 26, roundsB: 2 }),
      match('1-4 Swiss R2', 'd', 'c', { roundsA, roundsB: 20 }),
    ]
    const middle = (roundsA: number | null) =>
      build(played(roundsA), 'swiss-1-4')
        .outcomes.slice(1, 3)
        .map((o) => [o.label, o.teamId])
    expect(middle(26)).toEqual([
      ['Seed 2', 'd'],
      ['Seed 3', 'b'],
    ])
    // Shared, so the order between them says nothing.
    expect(middle(null).sort()).toEqual([
      ['Seed 2–3', 'b'],
      ['Seed 2–3', 'd'],
    ])
  })
})

describe('topSeedsFromSwiss', () => {
  const seeds = (matches: StageMatchInput[]) =>
    topSeedsFromSwiss(buildStageBrackets(matches, { teamCount: 24 })).map((s) => [s.seed, s.teamId])
  const played = (rounds: Partial<StageMatchInput> = {}) => [
    match('1-4 Swiss R1', 'a', 'd', rounds),
    match('1-4 Swiss R1', 'b', 'c', rounds),
    match('1-4 Swiss R2', 'a', 'b', rounds),
    match('1-4 Swiss R2', 'd', 'c', rounds),
  ]

  it('gives the finishing order', () => {
    const matches = played()
    matches[3] = match('1-4 Swiss R2', 'd', 'c', { roundsA: 26, roundsB: 0 })
    expect(seeds(matches)).toEqual([
      [1, 'a'],
      [2, 'd'],
      [3, 'b'],
      [4, 'c'],
    ])
  })

  it('leaves out seeds that are open or shared', () => {
    expect(seeds([])).toEqual([])
    expect(seeds(played().slice(0, 2))).toEqual([])
    expect(seeds(played().slice(0, 3))).toEqual([[1, 'a']])
    expect(seeds(played({ roundsA: null, roundsB: null }))).toEqual([
      [1, 'a'],
      [4, 'c'],
    ])
  })

  it('ignores the 5-8 Swiss', () => {
    expect(seeds([match('5-8 Swiss R1', 'a', 'd'), match('5-8 Swiss R2', 'a', 'b')])).toEqual([])
  })
})

describe('5-8 Swiss', () => {
  it('sends a team to playoffs on its first win and the 0-2 team to the Grudge Match', () => {
    const matches = [match('5-8 Swiss R1', 'a', 'd'), match('5-8 Swiss R1', 'b', 'c')]
    const early = build(matches, 'swiss-5-8')
    expect(pairs(early, 1)).toEqual([['d', 'c']])
    expect(early.outcomes.map((o) => o.teamId)).toEqual(['a', 'b', null, null])

    const done = build([...matches, match('5-8 Swiss R2', 'c', 'd')], 'swiss-5-8')
    expect(done.outcomes.map((o) => [o.label, o.record, o.teamId])).toEqual([
      ['Playoffs', '1–0', 'a'],
      ['Playoffs', '1–0', 'b'],
      ['Playoffs', '1–1', 'c'],
      ['Grudge Match', '0–2', 'd'],
    ])
  })
})

describe('LCQ', () => {
  const teams = Array.from({ length: 16 }, (_, i) => `t${i + 1}`)
  const roundOf16 = (label: (n: number) => string, extra = {}) =>
    Array.from({ length: 8 }, (_, i) =>
      match(label(i + 1), teams[i * 2]!, teams[i * 2 + 1]!, extra)
    )

  it('draws 16 teams over four rounds and carries winners forward', () => {
    const stage = build(
      roundOf16((n) => `LCQ Round of 16 ${n}`),
      'lcq'
    )
    expect(stage.rounds.map((r) => [r.name, r.slots.length])).toEqual([
      ['Round of 16', 8],
      ['Quarterfinals', 4],
      ['Semifinals', 2],
      ['Final', 1],
    ])
    expect(pairs(stage, 1)[0]).toEqual(['t1', 't3'])
    expect(stage.rounds.map((r) => r.connected)).toEqual([true, true, true, false])
  })

  it('draws no connectors, and guesses no pairing, while places are unknown', () => {
    const stage = build(
      roundOf16(() => 'LCQ Round of 16'),
      'lcq'
    )
    expect(stage.rounds[0]!.connected).toBe(false)
    expect(pairs(stage, 1)[0]).toEqual([null, null])
  })

  it('finds the places of unnumbered matches from who met next', () => {
    // t1 and t15 meet, so their first matches belong next to each other.
    const stage = build(
      [
        ...roundOf16(() => 'LCQ'),
        match('LCQ', 't1', 't15'),
        match('LCQ', 't3', 't5'),
        match('LCQ', 't7', 't9'),
        match('LCQ', 't11', 't13'),
        match('LCQ', 't1', 't3'),
        match('LCQ', 't7', 't11'),
        match('LCQ', 't7', 't1', { scoreA: 2, scoreB: 1 }),
      ],
      'lcq'
    )
    expect(stage.rounds.map((r) => r.connected)).toEqual([true, true, true, false])
    for (let r = 0; r < 3; r++) {
      const winners = stage.rounds[r]!.slots.map((s) => s.winnerId)
      const next = pairs(stage, r + 1)
      expect(next.flat()).toEqual(winners)
    }
    expect(stage.outcomes[0]!.teamId).toBe('t7')
  })

  it('keeps scores with their team when it lines a match up with the bracket', () => {
    const stage = build(
      [
        ...roundOf16((n) => `LCQ R16 ${n}`),
        match('LCQ QF 1', 't3', 't1', { scoreA: 2, scoreB: 1 }),
      ],
      'lcq'
    )
    expect(stage.rounds[1]!.slots[0]).toMatchObject({
      teamAId: 't1',
      teamBId: 't3',
      scoreA: 1,
      scoreB: 2,
      winnerId: 't3',
    })
  })

  it('never drops a match, even with one too many in a round', () => {
    const stage = build(
      [match('LCQ Final', 'a', 'b'), match('LCQ Final', 'a', 'b'), match('LCQ SF 1', 'a', 'c')],
      'lcq'
    )
    expect(stageSlots(stage).filter((s) => s.matchId)).toHaveLength(3)
  })
})

describe('Grudge Match', () => {
  const swiss = () => [
    match('5-8 Swiss R1', 'a', 'd'),
    match('5-8 Swiss R1', 'b', 'c'),
    match('5-8 Swiss R2', 'c', 'd'),
  ]

  it('appears with both teams once the 5-8 Swiss and the LCQ have settled them', () => {
    expect(build(swiss(), 'grudge')).toBeUndefined()
    const stage = build([...swiss(), match('LCQ Final', 'x', 'y')], 'grudge')
    expect(pairs(stage, 0)).toEqual([['d', 'x']])
    expect(stage.outcomes[0]!.teamId).toBeNull()
  })

  it('gives its winner the last playoff spot', () => {
    const stage = build([match('Grudge Match', 'x', 'd', { scoreA: 3, scoreB: 2 })], 'grudge')
    expect(stage.outcomes).toEqual([{ label: 'Playoffs, seed 8', record: null, teamId: 'x' }])
  })
})

describe('currentStage', () => {
  const now = Date.parse('2027-03-05T00:00:00Z')
  const played = { winnerId: 'a', at: '2027-03-01T00:00:00Z' }
  const at = (iso: string | null, live = false) => ({ winnerId: null, at: iso, live })

  it('prefers a live match, then the next one, across overlapping stages', () => {
    const lcq = { key: 'lcq' as const, slots: [played, at('2027-03-06T00:00:00Z')] }
    const swiss = { key: 'swiss-1-4' as const, slots: [played, at('2027-03-07T00:00:00Z')] }
    expect(currentStage([swiss, lcq], now)).toBe('lcq')
    const live = { ...swiss, slots: [played, at('2027-03-04T23:00:00Z', true)] }
    expect(currentStage([live, lcq], now)).toBe('swiss-1-4')
  })

  it('is not held back by an old match that never got a result', () => {
    const stuck = { key: 'lcq' as const, slots: [at('2027-03-01T00:00:00Z')] }
    const playoffs = { key: 'playoffs' as const, slots: [at('2027-03-20T00:00:00Z')] }
    expect(currentStage([stuck, playoffs], now)).toBe('playoffs')
  })

  it('falls back to the first unfinished stage, then the last', () => {
    const done = { key: 'lcq' as const, slots: [played] }
    const undated = { key: 'grudge' as const, slots: [at(null)] }
    expect(currentStage([done, undated], now)).toBe('grudge')
    expect(currentStage([done, { key: 'playoffs', slots: [played] }], now)).toBe('playoffs')
    expect(currentStage([], now)).toBeNull()
  })
})

describe('chosenStage', () => {
  it('uses the URL only when that stage is on the page', () => {
    expect(chosenStage('lcq', ['swiss-1-4', 'lcq'], 'swiss-1-4')).toBe('lcq')
    expect(chosenStage('grudge', ['swiss-1-4', 'lcq'], 'swiss-1-4')).toBe('swiss-1-4')
    expect(chosenStage(null, [], null)).toBeNull()
  })
})
