import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({ reads: 0, signups: 2 }))

vi.mock('#lib/supabase/admin.ts', () => {
  const from = (table: string) => {
    const query = {
      select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.head) {
          return {
            eq: async () => {
              db.reads += 1
              return { count: table === 'player_signups' ? db.signups : 0, error: null }
            },
          }
        }
        return query
      },
      eq: () => query,
      then: (resolve: (value: { data: Array<{ profile_id: string }>; error: null }) => void) => {
        db.reads += 1
        const rows =
          table === 'player_signups'
            ? Array.from({ length: db.signups }, (_, i) => ({ profile_id: `p${i}` }))
            : []
        return Promise.resolve({ data: rows, error: null }).then(resolve)
      },
    }
    return query
  }
  return { supabaseAdmin: { from } }
})

import { clearPageCaches } from '#lib/server/cache.ts'
import { getAdminPendingCounts, getAdminQueue } from './pending-counts'

describe('admin pending counts cache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    db.reads = 0
    db.signups = 2
    clearPageCaches()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shares cached counts across getAdminQueue and getAdminPendingCounts until invalidated', async () => {
    const [queue, counts] = await Promise.all([getAdminQueue(), getAdminPendingCounts()])
    expect(queue).toHaveLength(1)
    expect(counts.signups).toBe(2)
    expect(db.reads).toBe(6)

    await getAdminQueue()
    expect(db.reads).toBe(6)

    db.signups = 0
    clearPageCaches()
    expect(await getAdminQueue()).toEqual([])
    expect(db.reads).toBe(12)
  })
})
