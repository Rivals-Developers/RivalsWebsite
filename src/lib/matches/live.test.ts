import { describe, expect, it } from 'vitest'
import { isMatchLive, isMatchUpcoming } from './live'

const start = Date.parse('2026-12-26T02:00:00Z')
const hour = 3_600_000
const match = (status = 'scheduled', scheduled_at: string | null = '2026-12-26T02:00:00Z') => ({
  status,
  scheduled_at,
  best_of: 3,
})

describe('match state from the clock', () => {
  it('is upcoming, then live for the length of the series, then neither', () => {
    const at = (ms: number) => [isMatchUpcoming(match(), ms), isMatchLive(match(), ms)]
    expect(at(start - 1)).toEqual([true, false])
    expect(at(start)).toEqual([false, true])
    expect(at(start + 4 * hour - 1)).toEqual([false, true])
    expect(at(start + 4 * hour)).toEqual([false, false])
  })

  it('trusts a stored live or completed status over the clock', () => {
    expect(isMatchLive(match('live'), start + 72 * hour)).toBe(true)
    expect(isMatchLive(match('completed'), start)).toBe(false)
    expect(isMatchUpcoming(match('completed'), start - hour)).toBe(false)
  })

  it('counts an undated match as upcoming', () => {
    expect(isMatchUpcoming(match('scheduled', null), start)).toBe(true)
    expect(isMatchLive(match('scheduled', null), start)).toBe(false)
  })
})
