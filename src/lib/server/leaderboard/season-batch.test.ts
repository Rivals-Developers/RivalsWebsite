import { afterEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({ urls: [] as URL[], body: [] as unknown[] }))

// The real query builder over a stubbed fetch, so the request itself is checked.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        http.urls.push(new URL(String(input)))
        return new Response(JSON.stringify(http.body), {
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  }),
}))

import { loadSeasonStandingsBatch } from './season-batch'

const row = (id: string, metadata: Record<string, unknown> = {}) => ({
  id,
  display_name: id,
  source_filename: null,
  created_at: '2026-01-01T00:00:00Z',
  metadata,
  leaderboard_entries: [{ id: 1, teams: { season_id: 's1' } }],
})

afterEach(() => {
  http.urls = []
})

describe('loadSeasonStandingsBatch', () => {
  it("asks for the season's batches with one entry each, in one request", async () => {
    http.body = [row('newest'), row('older')]
    expect(await loadSeasonStandingsBatch('s1')).toEqual({
      id: 'newest',
      display_name: 'newest',
      source_filename: null,
      metadata: {},
    })
    expect(http.urls).toHaveLength(1)
    const query = http.urls[0].searchParams
    expect(http.urls[0].pathname).toBe('/rest/v1/stat_import_batches')
    expect(query.get('leaderboard_entries.teams.season_id')).toBe('eq.s1')
    expect(query.get('leaderboard_entries.limit')).toBe('1')
    expect(query.get('limit')).toBeNull()
  })

  it('prefers the table calculated from matches', async () => {
    http.body = [row('newest'), row('calc', { source: 'computed_from_matches', match_count: 2 })]
    expect((await loadSeasonStandingsBatch('s1'))?.id).toBe('calc')
  })

  it('is null for a season with no standings', async () => {
    http.body = []
    expect(await loadSeasonStandingsBatch('s1')).toBeNull()
  })
})
