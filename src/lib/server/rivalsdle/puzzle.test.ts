import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CluePlayer } from '#lib/rivalsdle.ts'

type Row = { day: string; number: number; answer_id: string; players: CluePlayer[] }
const h = vi.hoisted(() => ({
  rows: [] as unknown[],
  /** Runs just before an insert, to stand in for another server instance. */
  race: null as null | (() => void),
  clues: vi.fn(),
}))
vi.mock('#lib/server/rivalsdle/clues.ts', () => ({ loadCluePlayers: h.clues }))
vi.mock('#lib/supabase/admin.ts', () => {
  const rows = () => h.rows as Row[]
  return {
    supabaseAdmin: {
      from: () => ({
        select: () => ({
          eq: (_: string, day: string) => ({
            maybeSingle: async () => ({
              data: rows().find((r) => r.day === day) ?? null,
              error: null,
            }),
          }),
          order: () => ({
            range: async () => ({
              data: [...rows()].sort((a, b) => b.number - a.number),
              error: null,
            }),
          }),
        }),
        insert: async (row: Row) => {
          h.race?.()
          if (rows().some((r) => r.day === row.day || r.number === row.number))
            return { error: { code: '23505' } }
          rows().push(row)
          return { error: null }
        },
      }),
    },
  }
})

import { centralDay, loadPuzzle, pickAnswer } from './puzzle'

const player = (id: string, over: Partial<CluePlayer> = {}): CluePlayer => ({
  id,
  name: id,
  team: { name: 'T', tag: null, logo: null },
  teamIds: ['t'],
  agents: ['Sova'],
  rank: 'Diamond 1',
  season: 5,
  acs: 200,
  finish: 3,
  ...over,
})
const first = () => 0

beforeEach(() => {
  h.rows = []
  h.race = null
  h.clues.mockReset().mockResolvedValue([player('a'), player('b')])
})

describe('centralDay', () => {
  it('turns over at midnight Central, in winter and summer', () => {
    expect(centralDay(new Date('2026-12-27T05:59:00Z')).day).toBe('2026-12-26')
    expect(centralDay(new Date('2026-12-27T06:00:00Z')).day).toBe('2026-12-27')
    expect(centralDay(new Date('2027-07-01T04:59:00Z')).day).toBe('2027-06-30')
  })
  it('knows when the next one starts, across a year end and a clock change', () => {
    expect(centralDay(new Date('2026-12-31T18:00:00Z')).nextAt).toBe('2027-01-01T06:00:00.000Z')
    // Clocks go forward on 14 March 2027, so that day is 23 hours long.
    expect(centralDay(new Date('2027-03-14T12:00:00Z')).nextAt).toBe('2027-03-15T05:00:00.000Z')
  })
})

describe('pickAnswer', () => {
  it('allows one unknown clue in an answer, not two', () => {
    const oneGap = player('one', { agents: [] })
    const twoGaps = player('two', { agents: [], finish: null })
    expect(pickAnswer([twoGaps, oneGap], [], first)?.id).toBe('one')
    expect(pickAnswer([twoGaps], [], first)).toBeNull()
  })
  it('repeats nobody until everyone has been the answer', () => {
    const pool = ['a', 'b', 'c'].map((id) => player(id))
    expect(pickAnswer(pool, ['b', 'a'], first)?.id).toBe('c')
  })
  it('then leaves out the most recent answers', () => {
    const pool = Array.from({ length: 40 }, (_, i) => player(`p${i}`))
    const past = pool.map((p) => p.id)
    expect(pickAnswer(pool, past, first)?.id).toBe('p30')
    // A pool too small for that still gets an answer.
    expect(pickAnswer(pool.slice(0, 2), ['p0', 'p1'], first)?.id).toBe('p0')
  })
})

describe('loadPuzzle', () => {
  it('makes one puzzle a day and numbers them in order', async () => {
    const [one, again] = await Promise.all([loadPuzzle('2030-01-01'), loadPuzzle('2030-01-01')])
    expect(one).toMatchObject({ day: '2030-01-01', number: 1 })
    expect(again).toBe(one)
    const next = await loadPuzzle('2030-01-05')
    expect(next?.number).toBe(2)
    expect(next?.answer.id).not.toBe(one?.answer.id)
  })
  it("plays the other request's puzzle when two make it at once", async () => {
    h.race = () => {
      h.race = null
      h.rows.push({ day: '2030-02-01', number: 1, answer_id: 'b', players: [player('b')] })
    }
    expect((await loadPuzzle('2030-02-01'))?.answer.id).toBe('b')
    expect(h.rows).toHaveLength(1)
  })
  it('retries with the next number when another day claims it across midnight', async () => {
    h.race = () => {
      h.race = null
      h.rows.push({ day: '2030-02-10', number: 1, answer_id: 'a', players: [player('a')] })
    }
    const puzzle = await loadPuzzle('2030-02-11')
    expect(puzzle).toMatchObject({ day: '2030-02-11', number: 2 })
    expect(puzzle?.answer.id).toBe('b')
    expect(h.rows).toHaveLength(2)
  })
  it('has no puzzle without eligible players, and looks again next time', async () => {
    h.clues.mockResolvedValueOnce([])
    expect(await loadPuzzle('2030-03-01')).toBeNull()
    expect(await loadPuzzle('2030-03-01')).not.toBeNull()
  })
})
