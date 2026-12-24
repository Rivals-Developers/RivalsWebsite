import { describe, expect, it, vi } from 'vitest'

const { from, result } = vi.hoisted(() => {
  const result: { data: unknown; error: unknown } = { data: [], error: null }
  const query = { select: () => query, in: async () => result }
  return { from: vi.fn(() => query), result }
})
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from } }))

import { filterMatchDmOptIns } from './match-dms'

describe('filterMatchDmOptIns', () => {
  it('keeps only the players who opted in, in roster order', async () => {
    result.data = [{ discord_user_id: 'c' }, { discord_user_id: 'a' }]
    result.error = null
    expect(await filterMatchDmOptIns(['a', 'b', 'c'])).toEqual(['a', 'c'])
    expect(from).toHaveBeenCalledWith('discord_match_dm_optins')
  })

  it('DMs no one when the opt-ins cannot be read', async () => {
    result.data = null
    result.error = { message: 'down' }
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    expect(await filterMatchDmOptIns(['a'])).toEqual([])
  })

  it('skips the query for an empty roster', async () => {
    from.mockClear()
    expect(await filterMatchDmOptIns([])).toEqual([])
    expect(from).not.toHaveBeenCalled()
  })
})
