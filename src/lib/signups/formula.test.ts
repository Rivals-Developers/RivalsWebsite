import { describe, expect, it } from 'vitest'

import {
  buildPerformanceScale,
  computePlayerScore,
  performanceScore,
  rankPoints,
  rankScore,
  roundRating,
  type PerformanceScale,
} from './formula'

describe('rankPoints', () => {
  it('uses a linear scale from Iron 1 to Radiant', () => {
    expect(rankPoints('Iron 1')).toBe(1)
    expect(rankPoints('Silver 1')).toBe(7)
    expect(rankPoints('Ascendant 3')).toBe(21)
    expect(rankPoints('Immortal 1')).toBe(22)
    expect(rankPoints('Immortal 2')).toBe(23)
    expect(rankPoints('Radiant')).toBe(25)
  })

  it('returns null for missing or unknown ranks', () => {
    expect(rankPoints(null)).toBeNull()
    expect(rankPoints('Unrated')).toBeNull()
  })
})

describe('rankScore', () => {
  it('weights peak 0.65 and current 0.35', () => {
    expect(rankScore('Immortal 1', 'Immortal 2')).toBeCloseTo(22.65, 10)
    expect(rankScore('Ascendant 2', null)).toBeNull()
  })
})

/** Top performer +2 SD, bottom −2 SD at rank score 13; no-stats line 7 + 0.6·r. */
const SCALE: PerformanceScale = {
  topPerf: 2,
  bottomPerf: -2,
  bottomRankScore: 13,
  noStats: { a: 7, b: 0.6 },
}

describe('performanceScore', () => {
  it('runs from the bottom performer at their rank to the top performer at 25', () => {
    expect(performanceScore({ perf: 2, rankThen: null }, 10, SCALE)).toBe(25)
    expect(performanceScore({ perf: -2, rankThen: null }, 22, SCALE)).toBe(13)
    expect(performanceScore({ perf: 0, rankThen: null }, 22, SCALE)).toBe(19)
  })

  it('gives a player without stats the rank average, never above their rank', () => {
    // 7 + 0.6 × 25 = 22 is below Radiant: held to average.
    expect(performanceScore(null, 25, SCALE)).toBeCloseTo(22, 10)
    // 7 + 0.6 × 11 = 13.6 is above Gold 2: they keep their rank.
    expect(performanceScore(null, 11, SCALE)).toBe(11)
  })

  it('is the rank score itself without a scale', () => {
    expect(performanceScore({ perf: 1, rankThen: null }, 18, null)).toBe(18)
  })
})

describe('buildPerformanceScale', () => {
  it('takes the top and bottom performers and fits the no-stats line', () => {
    const scale = buildPerformanceScale([
      { rankScore: 13, perf: -1 },
      { rankScore: 19, perf: 0 },
      { rankScore: 25, perf: 1 },
      { rankScore: 20, perf: null },
      { rankScore: null, perf: 3 },
    ])!
    expect(scale.topPerf).toBe(1)
    expect(scale.bottomPerf).toBe(-1)
    expect(scale.bottomRankScore).toBe(13)
    // Scores 13, 19, 25 at ranks 13, 19, 25: the line is the identity.
    expect(scale.noStats.a).toBeCloseTo(0, 10)
    expect(scale.noStats.b).toBeCloseTo(1, 10)
  })

  it('needs at least two players with stats', () => {
    expect(buildPerformanceScale([{ rankScore: 20, perf: 1 }])).toBeNull()
  })
})

describe('computePlayerScore', () => {
  it('is 0.75 × rank + 0.25 × performance', () => {
    const result = computePlayerScore({
      currentRank: 'Immortal 1',
      peakRank: 'Immortal 2',
      performance: { perf: 1, rankThen: 'Immortal 1' },
      scale: SCALE,
    })
    expect(result.weightedRankScore).toBeCloseTo(22.65, 10)
    expect(result.performanceScore).toBe(22)
    expect(roundRating(result.total!)).toBe(22.49)
  })

  it('leaves the total blank when either rank is missing', () => {
    const perf = { perf: 1, rankThen: 'Ascendant 2' }
    const noPeak = computePlayerScore({
      currentRank: 'Ascendant 2',
      peakRank: null,
      performance: perf,
      scale: SCALE,
    })
    expect(noPeak.currentPoints).toBe(20)
    expect(noPeak.total).toBeNull()
    expect(noPeak.performanceScore).toBeNull()
  })

  it('scores a player without stats at the rank average when that is lower', () => {
    const result = computePlayerScore({
      currentRank: 'Diamond 3',
      peakRank: 'Diamond 3',
      performance: null,
      scale: SCALE,
    })
    // 7 + 0.6 × 18 = 17.8 is under Diamond 3's 18, so it applies.
    expect(roundRating(result.total!)).toBe(roundRating(0.75 * 18 + 0.25 * 17.8))
  })
})
