import { describe, expect, it } from 'vitest'
import { isMatchLive, isMatchUpcoming } from './live'

const start = Date.parse('2026-12-26T02:00:00Z')
const hour = 3_600_000
const match = (
  status = 'scheduled',
  scheduled_at: string | null = '2026-12-26T02:00:00Z',
  best_of = 3
) => ({
  status,
  scheduled_at,
  best_of,
})

describe('match state from the clock', () => {
  it.each([1, 3, 5])('is upcoming, then live for an hour a map in a best of %i', (bestOf) => {
    const m = match('scheduled', '2026-12-26T02:00:00Z', bestOf)
    const at = (ms: number) => [isMatchUpcoming(m, ms), isMatchLive(m, ms)]
    expect(at(start - 1)).toEqual([true, false])
    expect(at(start)).toEqual([false, true])
    expect(at(start + bestOf * hour - 1)).toEqual([false, true])
    expect(at(start + bestOf * hour)).toEqual([false, false])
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
