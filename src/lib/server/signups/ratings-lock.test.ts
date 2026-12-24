import { describe, expect, it, vi } from 'vitest'
import { isRatingsLocked } from './performance'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))

describe('isRatingsLocked', () => {
  const opens = '2026-12-13T20:00:00Z'
  const at = (iso: string) => new Date(iso).getTime()

  it('locks once the calculator opens', () => {
    expect(isRatingsLocked(opens, at('2026-12-13T19:59:59Z'))).toBe(false)
    expect(isRatingsLocked(opens, at('2026-12-13T20:00:00Z'))).toBe(true)
  })

  it('stays unlocked with no open time, or one it cannot read', () => {
    expect(isRatingsLocked(null, at('2030-01-01T00:00:00Z'))).toBe(false)
    expect(isRatingsLocked('not a date', at('2030-01-01T00:00:00Z'))).toBe(false)
  })
})
