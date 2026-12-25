import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  batches: [] as { id: string; season_id: string | null; metadata: Record<string, unknown> }[],
  entries: {} as Record<string, { team_id: string; rank: number }[]>,
  failing: null as string | null,
  /** Batches whose entries were read, in order. */
  read: [] as string[],
}))

vi.mock('#lib/supabase/admin.ts', () => {
  const chain = (result: () => unknown) => {
    const q: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
    }
    for (const m of ['select', 'filter', 'order', 'eq', 'maybeSingle']) q[m] = () => q
    return q
  }
  return {
    supabaseAdmin: {
      from(table: string) {
        if (table === 'seasons') return chain(() => ({ data: { id: 's1' }, error: null }))
        if (table === 'stat_import_batches') return chain(() => ({ data: db.batches, error: null }))
        return {
          select: () => ({
            eq: async (_: string, id: string) => {
              db.read.push(id)
              return db.failing === id
                ? { data: null, error: { message: 'down' } }
                : { data: db.entries[id] ?? [], error: null }
            },
          }),
        }
      },
    },
  }
})

import { getSeasonStandingsRanks, invalidateStandingsRanks } from './ranks'

const batch = (id: string, metadata: Record<string, unknown> = {}) => ({
  id,
  season_id: 's1',
  metadata,
})

describe('getSeasonStandingsRanks', () => {
  beforeEach(() => {
    invalidateStandingsRanks()
    db.read = []
    db.failing = null
    db.entries = {
      calculated: [{ team_id: 'a', rank: 1 }],
      newest: [{ team_id: 'a', rank: 2 }],
      oldest: [{ team_id: 'a', rank: 3 }],
    }
  })

  it('reads only the preferred batch, not every past import', async () => {
    db.batches = [
      batch('newest'),
      batch('calculated', { source: 'computed_from_matches', match_count: 4 }),
      batch('oldest'),
    ]
    expect(await getSeasonStandingsRanks('s1')).toEqual({ a: 1 })
    expect(db.read).toEqual(['calculated'])
  })

  it('falls back past an import that holds no rows', async () => {
    db.batches = [batch('empty'), batch('newest'), batch('oldest')]
    expect(await getSeasonStandingsRanks('s1')).toEqual({ a: 2 })
    expect(db.read).toEqual(['empty', 'newest'])
  })

  it("shows no ranks rather than an older import's when a read fails", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.batches = [batch('newest'), batch('oldest')]
    db.failing = 'newest'
    expect(await getSeasonStandingsRanks('s1')).toEqual({})
  })
})
