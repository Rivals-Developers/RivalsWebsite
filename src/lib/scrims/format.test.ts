import { describe, expect, it } from 'vitest'
import { eveningLeft, eveningSpan, fmtStanding, startsIn } from './format'

const now = new Date('2026-12-07T18:00:00Z')
const after = (min: number) => new Date(+now + min * 60_000)

describe('startsIn', () => {
  it('counts minutes under an hour, rounding up', () => {
    expect(startsIn(after(24.2), now)).toBe('in 25 min')
    expect(startsIn(after(0.1), now)).toBe('in 1 min')
  })
  it('drops minutes past an hour', () => expect(startsIn(after(4 * 60 + 27), now)).toBe('in 4h'))
  it('shows days and hours past a day', () =>
    expect(startsIn(after(27 * 60 + 5), now)).toBe('in 1d 3h'))
})

describe('fmtStanding', () => {
  const team = { id: 't', name: 'T', tag: null, logo_url: null }
  it('reads place and record', () =>
    expect(fmtStanding({ ...team, standing: { rank: 3, wins: 5, losses: 2 } })).toBe('3rd, 5–2'))
  it('is empty before results', () => expect(fmtStanding({ ...team, standing: null })).toBe(''))
})

describe('evening axis', () => {
  // 2026-12-07 is CST (UTC-6): 01:00Z = 7 PM Central.
  const ct = (h: number, d = 8) => new Date(Date.UTC(2026, 11, d, h + 6))
  it('puts 3 PM at 0%, 8 PM at 50% and 1 AM at 100%', () => {
    expect(eveningLeft(ct(15, 7))).toBe(0)
    expect(eveningLeft(ct(20, 7))).toBe(50)
    expect(eveningLeft(ct(25, 7))).toBe(100)
  })
  it('runs a window past midnight to its real end', () =>
    expect(eveningSpan(ct(22, 7), ct(26, 7))).toEqual({ left: 70, right: 100 }))
  it('clips a window that starts before the axis', () =>
    expect(eveningSpan(ct(13, 7), ct(17, 7))).toEqual({ left: 0, right: 20 }))
})
