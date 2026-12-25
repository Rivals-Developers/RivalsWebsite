import { describe, expect, it } from 'vitest'
import { fetchAllRowsByKey, fetchAllRowsByKeyResult } from './fetch-all'

type FakeRow = { id: number; name: string }

function fakeTable<T extends Record<string, string | number>>(allRows: T[]) {
  const calls: Array<{ gt?: { col: string; val: string | number }; limit?: number }> = []
  const build = () => {
    let gtFilter: { col: string; val: string | number } | undefined
    let orderCol = 'id'
    let ascending = true
    const query = {
      gt(col: string, val: string | number) {
        gtFilter = { col, val }
        return query
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col
        ascending = opts?.ascending ?? true
        return query
      },
      async limit(count: number) {
        calls.push({ gt: gtFilter, limit: count })
        let slice = [...allRows]
        if (gtFilter) {
          slice = slice.filter((r) => r[gtFilter!.col] > gtFilter!.val)
        }
        slice.sort((a, b) => {
          const av = a[orderCol]
          const bv = b[orderCol]
          if (av === bv) return 0
          return (av < bv ? -1 : 1) * (ascending ? 1 : -1)
        })
        return { data: slice.slice(0, count), error: null }
      },
    }
    return query
  }
  return { build, calls }
}

describe('fetchAllRowsByKey', () => {
  it('pages across multiple 1000-row chunks using keyset cursors', async () => {
    const rows: FakeRow[] = Array.from({ length: 2350 }, (_, i) => ({
      id: i + 1,
      name: `row-${i + 1}`,
    }))
    const { build, calls } = fakeTable(rows)

    const result = await fetchAllRowsByKey<FakeRow>(build)
    expect(result).toHaveLength(2350)
    expect(result[0]?.id).toBe(1)
    expect(result.at(-1)?.id).toBe(2350)
    expect(calls).toEqual([
      { gt: undefined, limit: 1000 },
      { gt: { col: 'id', val: 1000 }, limit: 1000 },
      { gt: { col: 'id', val: 2000 }, limit: 1000 },
    ])
  })

  it('supports a custom key column such as profile_id', async () => {
    const rows = Array.from({ length: 1005 }, (_, i) => ({
      profile_id: `p-${String(i).padStart(4, '0')}`,
    }))
    const { build, calls } = fakeTable(rows)

    const result = await fetchAllRowsByKey(build, 'profile_id')
    expect(result).toHaveLength(1005)
    expect(calls).toEqual([
      { gt: undefined, limit: 1000 },
      { gt: { col: 'profile_id', val: 'p-0999' }, limit: 1000 },
    ])
  })

  it('returns the error and drops partial pages on failure', async () => {
    let page = 0
    const build = () => {
      const query = {
        gt: () => query,
        order: () => query,
        limit: async () => {
          page += 1
          if (page === 1) {
            return {
              data: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 })),
              error: null,
            }
          }
          return { data: null, error: { message: 'db down' } }
        },
      }
      return query
    }

    const result = await fetchAllRowsByKeyResult<{ id: number }>(build)
    expect(result).toEqual({ data: [], error: { message: 'db down' } })
  })
})
