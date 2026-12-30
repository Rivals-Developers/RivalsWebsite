import { beforeEach, expect, it, vi } from 'vitest'

// Answers like PostgREST: at most 1,000 rows a page, however many match.
const db = vi.hoisted(() => {
  type Row = Record<string, string>
  const state = { tables: {} as Record<string, Row[]>, notified: [] as string[] }
  function from(table: string) {
    let after = ''
    let first = 0
    let last = 999
    const q = {
      select: () => q,
      or: () => q,
      eq: () => q,
      order: () => q,
      gt: (_column: string, value: string) => ((after = value), q),
      limit: (count: number) => ((last = first + count - 1), q),
      range: (from: number, to: number) => (([first, last] = [from, to]), q),
      insert: async (rows: Row[]) => {
        state.notified.push(...rows.map((r) => r.recipient_profile_id))
        return { error: null }
      },
      then: (resolve: (value: unknown) => unknown) =>
        resolve({
          data: (state.tables[table] ?? [])
            .filter((r) => r.id > after)
            .slice(first, Math.min(last + 1, first + 1000)),
          error: null,
        }),
    }
    return q
  }
  return { state, from }
})
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from: db.from } }))
vi.mock('#lib/server/discord/announce.ts', () => ({}))

import { notifyPickemOpened, notifyPickemScored } from './events'

const season = { id: 's-1', code: 's1', name: 'Season 1' }
const ids = Array.from({ length: 2300 }, (_, i) => `p-${String(i).padStart(4, '0')}`)

beforeEach(() => {
  db.state.notified = []
  db.state.tables = {
    profiles: ids.map((id) => ({ id })),
    pickem_submissions: ids.map((id) => ({ id: `sub-${id}`, profile_id: id })),
  }
})

it('tells every member that a pick’em opened, past the 1,000-row cap', async () => {
  await notifyPickemOpened(season, { lockAt: null })
  expect(db.state.notified).toEqual(ids)
})

it('tells everyone who submitted picks that they were scored, past the 1,000-row cap', async () => {
  await notifyPickemScored(season, 'event-1')
  expect(db.state.notified).toEqual(ids)
})
