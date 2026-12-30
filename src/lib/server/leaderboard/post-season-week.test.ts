import { describe, expect, it } from 'vitest'

import { buildStageBrackets, type StageMatchInput } from '#lib/seasons/stage-brackets.ts'
import type { SeasonBracket } from '#lib/server/seasons/bracket.ts'
import { postSeasonWeek } from './post-season-week'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2027-03-08T15:00:00Z')
const at = (days: number) => new Date(NOW + days * DAY).toISOString()

/** A played match A wins 2-0, `days` from now; a scheduled one when that is in the future. */
function match(designation: string, a: string, b: string, days: number): StageMatchInput {
  const played = days < 0
  return {
    id: `${designation}-${a}-${b}`,
    designation,
    status: played ? 'completed' : 'scheduled',
    teamAId: a,
    teamBId: b,
    scoreA: played ? 2 : 0,
    scoreB: 0,
    winnerId: played ? a : null,
    at: at(days),
    forfeit: false,
    roundsA: 26,
    roundsB: 10,
  }
}

const week = (matches: StageMatchInput[], bracket: SeasonBracket | null = null) =>
  postSeasonWeek(buildStageBrackets(matches, { teamCount: 24 }), bracket, NOW, 7 * DAY)

describe('postSeasonWeek', () => {
  it('splits the week by stage, with what each one settled', () => {
    const { stages } = week([
      match('5-8 Swiss R1', 'e', 'f', -10),
      match('5-8 Swiss R1', 'g', 'h', -9),
      match('5-8 Swiss R2', 'f', 'h', -2),
      match('LCQ Final', 'x', 'y', -1),
    ])
    expect(stages.map((s) => s.key)).toEqual(['swiss-5-8', 'lcq'])
    // Round 1 was the week before.
    expect(stages[0]!.results.map((r) => [r.round, r.winnerId])).toEqual([['Round 2', 'f']])
    expect(stages[0]!.outcomes).toContainEqual({ label: 'To the Grudge Match', teamIds: ['h'] })
    expect(stages[1]!.outcomes).toEqual([{ label: 'To the Grudge Match', teamIds: ['x'] }])
  })

  it('says the Grudge Match winner is in playoffs', () => {
    const { stages } = week([match('Grudge Match', 'h', 'x', -1)])
    expect(stages[0]).toMatchObject({
      key: 'grudge',
      results: [{ round: null, scoreA: 2, scoreB: 0, winnerId: 'h' }],
      outcomes: [{ label: 'Into playoffs as seed 8', teamIds: ['h'] }],
    })
  })

  it('lists only the coming week, soonest first', () => {
    const { stages, upcoming } = week([
      match('LCQ Quarterfinal 2', 'c', 'd', 3),
      match('1-4 Swiss R1', 'a', 'b', 1),
      match('Grudge Match', 'h', 'x', 9),
    ])
    expect(stages).toEqual([])
    expect(upcoming.map((m) => m.key)).toEqual(['swiss-1-4', 'lcq'])
  })

  it('reads the playoff bracket and its champion', () => {
    const slot = (id: string, label: string, winnerId: string | null) => ({
      id,
      label,
      groupKey: label,
      points: 1,
      teamAId: 'a',
      teamBId: 'b',
      winnerId,
    })
    const bracket: SeasonBracket = {
      slots: [slot('lb_final', 'Lower Final', 'b'), slot('grand_final', 'Grand Final', 'a')],
      teams: {},
      matchIds: {},
      // The lower final was decided by an admin, so it has no date to place it in a week.
      series: { grand_final: { a: 3, b: 1, at: at(-1), forfeit: false } },
    }
    const { stages } = week([], bracket)
    expect(stages).toEqual([
      {
        key: 'playoffs',
        results: [
          {
            round: 'Grand Final',
            teamAId: 'a',
            teamBId: 'b',
            scoreA: 3,
            scoreB: 1,
            winnerId: 'a',
            forfeit: false,
          },
        ],
        outcomes: [{ label: 'Champions', teamIds: ['a'] }],
      },
    ])
  })
})
