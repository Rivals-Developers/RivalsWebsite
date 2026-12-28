import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({ urls: [] as URL[], body: [] as unknown, status: 200 }))

// The real query builder over a stubbed fetch, so the request itself is checked.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        http.urls.push(new URL(String(input)))
        return new Response(JSON.stringify(http.body), {
          status: http.status,
          headers: { 'content-type': 'application/json' },
        })
      },
    },
  }),
}))

import { forgetQueuedTeams, isQueuedMatch, loadQueuedTeams } from './queued'

beforeEach(() => {
  vi.useFakeTimers()
  http.urls = []
  http.body = [{ id: 'queued', season_id: 's5' }]
  http.status = 200
  forgetQueuedTeams()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('loadQueuedTeams', () => {
  it('asks for unannounced teams of league seasons started by today in Central Time', async () => {
    // Still January 9 in Chicago.
    vi.setSystemTime('2027-01-10T04:00:00Z')
    expect(await loadQueuedTeams()).toEqual(new Map([['queued', 's5']]))

    const query = http.urls[0].searchParams
    expect(http.urls[0].pathname).toBe('/rest/v1/teams')
    expect(query.get('team_roster_announcements')).toBe('is.null')
    expect(query.get('approval_status')).toBe('eq.approved')
    expect(query.get('season.kind')).toBe('eq.rivals')
    expect(query.getAll('season.starts_on')).toEqual(['gte.2026-11-25', 'lte.2027-01-09'])
  })

  it('reads again once a team is announced', async () => {
    await loadQueuedTeams()
    await loadQueuedTeams()
    expect(http.urls).toHaveLength(1)

    http.body = []
    forgetQueuedTeams()
    expect((await loadQueuedTeams()).size).toBe(0)
  })

  it('hides nothing when the read fails, and tries again next time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    http.status = 400
    http.body = { message: 'bad' }
    expect((await loadQueuedTeams()).size).toBe(0)

    http.status = 200
    http.body = [{ id: 'queued', season_id: 's5' }]
    expect((await loadQueuedTeams()).has('queued')).toBe(true)
  })
})

describe('isQueuedMatch', () => {
  const queued = new Map([['queued', 's5']])
  const match = (status: string, a: string, b: string) => ({ status, team_a_id: a, team_b_id: b })

  it('covers a match still to be played by a queued team, on either side', () => {
    expect(isQueuedMatch(match('scheduled', 'queued', 'in'), queued)).toBe(true)
    expect(isQueuedMatch(match('live', 'in', 'queued'), queued)).toBe(true)
    expect(isQueuedMatch(match('scheduled', 'in', 'other'), queued)).toBe(false)
  })

  it('leaves played matches alone', () => {
    expect(isQueuedMatch(match('completed', 'queued', 'in'), queued)).toBe(false)
  })
})
