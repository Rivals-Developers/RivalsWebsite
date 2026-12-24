import { describe, expect, it } from 'vitest'
import { resolveSeasonStatBatchIds } from '#lib/server/stats/season-batches.ts'
import { pickPerformanceSeasons, wholeSeasonBatchIds, type SeasonRow } from './performance-seasons'

const season = (n: number, over: Partial<SeasonRow> = {}): SeasonRow => ({
  id: `s${n}`,
  code: `rivals${n}`,
  kind: 'rivals',
  ends_on: null,
  metadata: null,
  ...over,
})
const batch = (id: string, season_id: string, matches: string[]) => ({
  id,
  season_id,
  metadata: { source_match_ids: matches },
})
const past = [1, 2, 3, 4].map((n) => season(n))
const TODAY = '2027-05-01'
const summary = (list: ReturnType<typeof pickPerformanceSeasons>) =>
  list.map((s) => [s.code, s.weight])

describe('pickPerformanceSeasons', () => {
  it('rates Season 5 on Season 3 and, at double weight, Season 4', () => {
    const picked = pickPerformanceSeasons(season(5), [season(5), ...past], [], TODAY)
    expect(picked).toEqual([
      { code: 'rivals3', weight: 0.5, batchIds: resolveSeasonStatBatchIds({ code: 'rivals3' }) },
      { code: 'rivals4', weight: 1, batchIds: resolveSeasonStatBatchIds({ code: 'rivals4' }) },
    ])
  })

  it('rolls forward for Season 6, reading Season 5 from its generated stats', () => {
    const seasons = [season(6), season(5, { ends_on: '2027-04-30' }), ...past]
    const picked = pickPerformanceSeasons(season(6), seasons, [batch('b', 's5', ['m'])], TODAY)
    expect(summary(picked)).toEqual([
      ['rivals4', 0.5],
      ['rivals5', 1],
    ])
    expect(picked[1]!.batchIds).toEqual(['b'])
  })

  it('leaves out a season that is still being played, has no stats, or is external', () => {
    const batches = [batch('b', 's5', ['m'])]
    for (const five of [
      season(5, { ends_on: '2027-05-01' }),
      season(5, { id: 'no-stats' }),
      season(5, { kind: 'external' }),
    ])
      expect(summary(pickPerformanceSeasons(season(6), [five, ...past], batches, TODAY))).toEqual([
        ['rivals3', 0.5],
        ['rivals4', 1],
      ])
  })
})

describe('wholeSeasonBatchIds', () => {
  it('adds up the stages without counting a match twice', () => {
    expect(
      wholeSeasonBatchIds([
        batch('week-1', 's5', ['m1']),
        batch('playoffs', 's5', ['m4', 'm5']),
        batch('regular', 's5', ['m1', 'm2', 'm3']),
        batch('empty', 's5', []),
      ])
    ).toEqual(['regular', 'playoffs'])
  })
})
