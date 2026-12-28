import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({
  calls: [] as { path: string; body: Record<string, unknown> | null }[],
  savedBatchId: null as string | null,
}))

// The real query builder over a stubbed fetch, so the requests themselves are checked.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname.replace('/rest/v1/', '')
        http.calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null })
        const replies: Record<string, unknown> = {
          'rpc/start_standings_calculation': 7,
          'rpc/save_season_standings': http.savedBatchId,
          teams: [
            { id: 't1', name: 'One', tag: 'ONE', status: 'active', metadata: {} },
            { id: 't2', name: 'Two', tag: 'TWO', status: 'active', metadata: {} },
          ],
        }
        return new Response(JSON.stringify(path in replies ? replies[path] : []), {
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  }),
}))

const queued = vi.hoisted(() => new Map<string, string>())
vi.mock('#lib/server/teams/queued.ts', () => ({ loadQueuedTeams: async () => queued }))

import { calculateSeasonStandings, publishSeasonStandings } from './computed'

const paths = () => http.calls.map((call) => call.path)

beforeEach(() => {
  http.calls = []
  queued.clear()
})

describe('publishSeasonStandings', () => {
  it('takes its number before reading, then saves the batch and rows in one request', async () => {
    http.savedBatchId = 'batch'
    const standings = await publishSeasonStandings('s1', 'admin')

    expect(paths()[0]).toBe('rpc/start_standings_calculation')
    expect(paths().at(-1)).toBe('rpc/save_season_standings')
    expect(http.calls.at(-1)?.body).toMatchObject({
      p_calculation: 7,
      p_batch: { season_id: 's1', row_count: 2 },
      p_rows: [{ split: 'computed' }, { split: 'computed' }],
    })
    expect(standings.batch?.id).toBe('batch')
  })

  it('returns the current table when a later calculation was saved first', async () => {
    http.savedBatchId = null
    await publishSeasonStandings('s1', 'admin')
    expect(paths().filter((path) => path === 'matches')).toHaveLength(2)
    expect(paths().lastIndexOf('matches')).toBeGreaterThan(
      paths().indexOf('rpc/save_season_standings')
    )
  })

  it('leaves queued teams out of the published table but not the admin one', async () => {
    http.savedBatchId = 'batch'
    queued.set('t2', 's1')
    const published = await publishSeasonStandings('s1', 'admin')
    expect(published.rows.map((row) => row.team_id)).toEqual(['t1'])

    const admin = await calculateSeasonStandings('s1')
    expect(admin.rows.map((row) => row.team_id)).toEqual(['t1', 't2'])
  })
})
