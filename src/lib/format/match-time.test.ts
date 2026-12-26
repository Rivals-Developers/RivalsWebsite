import { afterEach, describe, expect, it, vi } from 'vitest'
import { installRequestTimeZone, withTimeZone } from '#lib/server/time-zone.ts'
import { formatMatchClock, formatMatchDay, formatMatchTime, formatMatchWeek } from './match-time'

installRequestTimeZone()
const kickoff = '2025-08-10T01:00:00Z'

afterEach(() => vi.unstubAllGlobals())

describe('match times', () => {
  it("renders each request in its own reader's zone on the server", () => {
    const clock = (zone: string) => withTimeZone(zone, () => formatMatchClock(kickoff))
    expect(clock('America/Chicago')).toBe('8:00 PM CDT')
    expect(clock('America/New_York')).toBe('9:00 PM EDT')
    expect(clock('America/Chicago')).toBe('8:00 PM CDT')
  })

  it('reads the same as the built-in date methods', () => {
    withTimeZone('America/Chicago', () => {
      expect(formatMatchTime(kickoff)).toBe('Sat, Aug 9, 2025, 8:00 PM CDT')
      expect(formatMatchDay(kickoff)).toBe('Sat, Aug 9, 2025')
      expect(formatMatchWeek('2025-08-06T12:00:00Z')).toBe('Week of Aug 4, 2025')
    })
  })

  it("starts the week on the reader's Monday, whatever zone the server is in", () => {
    const week = (zone: string) => withTimeZone(zone, () => formatMatchWeek('2025-08-04T02:00:00Z'))
    expect(week('America/Chicago')).toBe('Week of Jul 28, 2025')
    expect(week('Asia/Tokyo')).toBe('Week of Aug 4, 2025')
  })

  it('builds one formatter for many dates in the browser', () => {
    vi.stubGlobal('window', {})
    const build = vi.spyOn(Intl, 'DateTimeFormat')
    const days = Array.from({ length: 50 }, (_, i) =>
      formatMatchDay(new Date(Date.UTC(2024, 0, 1 + i, 12)).toISOString())
    )
    expect(new Set(days).size).toBe(50)
    expect(build).toHaveBeenCalledTimes(1)
    build.mockRestore()
  })
})
