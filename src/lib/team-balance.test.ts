import { describe, expect, it } from 'vitest'
import { capTagText, checkLineup, highCapReason, isImmortalPeak } from './team-balance'

describe('highCapReason', () => {
  it('counts an Immortal 2+ peak', () => {
    expect(highCapReason('Immortal 2', 15)).toBe('peak')
    expect(highCapReason('Radiant', null)).toBe('peak')
  })

  it('does not count an Immortal 1 peak on its own', () => {
    expect(highCapReason('Immortal 1', 20.99)).toBeNull()
    expect(highCapReason('Immortal 1', null)).toBeNull()
  })

  it('counts performance of 21 and over at any rank', () => {
    expect(highCapReason('Immortal 1', 21.01)).toBe('performance')
    expect(highCapReason('Ascendant 2', 25.9)).toBe('performance')
    expect(highCapReason('Ascendant 2', 21)).toBe('performance')
    expect(highCapReason('Ascendant 2', 20.99)).toBeNull()
  })

  it("follows an admin's override over the rule", () => {
    expect(highCapReason('Ascendant 3', 18, true)).toBe('manual')
    expect(highCapReason('Immortal 3', 23, false)).toBeNull()
    // Already counted by the rule, so the real reason still shows.
    expect(highCapReason('Immortal 2', 15, true)).toBe('peak')
    expect(highCapReason('Ascendant 3', 18, null)).toBeNull()
  })
})

describe('capTagText', () => {
  it('highlights a player an admin set to count', () => {
    expect(capTagText('Ascendant 3', 'manual')).toEqual({ text: 'Imm-level', high: true })
    expect(capTagText('Immortal 1', 'manual')).toEqual({
      text: 'Imm 1 peak · Imm-level',
      high: true,
    })
  })

  it('keeps only the muted peak tag for an exempted Immortal', () => {
    expect(capTagText('Immortal 3', null)).toEqual({ text: 'Imm 3 peak', high: false })
  })
})

describe('isImmortalPeak', () => {
  it('includes every Immortal and Radiant peak', () => {
    expect(isImmortalPeak('Immortal 1')).toBe(true)
    expect(isImmortalPeak('Radiant')).toBe(true)
    expect(isImmortalPeak('Ascendant 3')).toBe(false)
    expect(isImmortalPeak(null)).toBe(false)
  })
})

describe('checkLineup', () => {
  const limits = { minTotal: 94, maxTotal: 99, maxHighTotal: 63, maxImmortals: 3 }
  const p = (rating: number, high = false) => ({ rating, high, immortal: high })

  it('allows totals exactly on the limits, whatever float noise adds', () => {
    expect(
      checkLineup([p(21, true), p(21, true), p(21, true), p(17.9), p(18.1)], limits)
    ).toMatchObject({ total: 99, highTotal: 63, immortals: 3, problems: [] })
    expect(checkLineup([p(18.7), p(18.7), p(18.7), p(18.7), p(19.2)], limits).problems).toEqual([])
  })

  it('holds a partial lineup to the maximums only', () => {
    expect(checkLineup([p(20)], limits).problems).toEqual([])
    expect(checkLineup([p(50), p(50)], limits).problems).toEqual([
      { heading: 'Over the cap.', text: 'Total rating 100.00 is over 99 by 1.00.' },
    ])
  })
})
