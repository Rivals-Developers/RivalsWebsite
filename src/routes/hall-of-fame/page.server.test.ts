import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ loads: 0 }))

vi.mock('#lib/supabase/admin.ts', () => {
  const query: Record<string, unknown> = {
    then: (done: (result: unknown) => unknown) => done({ data: [], error: null }),
  }
  for (const method of ['select', 'eq', 'not', 'order']) query[method] = () => query
  return { supabaseAdmin: { from: () => query } }
})
vi.mock('#lib/server/nav-visibility.ts', () => ({ requireNavPage: async () => {} }))
vi.mock('#lib/server/records/tracks.ts', () => ({
  RIVALS_TRACK: 'rivals',
  loadRecordTracks: async () => {
    const rivals = { key: 'rivals', label: 'Rivals', isSideLeague: false }
    return { rivals, sideLeague: null, display: rivals, pastSideLeagues: [], endedSideLeagues: [] }
  },
}))
vi.mock('#lib/server/records/read.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/records/read.ts')>()),
  loadRecordViewer: async (sub?: string) =>
    sub ? { profileId: `${sub}-id`, puuids: new Set() } : null,
  loadTrackRecords: async () => {
    h.loads++
    const context = { tied_off_profile_ids: ['tied-id'], tied_off_puuids: ['secret'] }
    return [{ key: 'kills', top: [{ holder: null, puuid: null, context }] }]
  },
}))

describe('/hall-of-fame load', () => {
  let load: typeof import('./+page.server').load
  const open = (sub?: string) =>
    load({
      locals: { user: sub ? { sub, role: 'user' } : null } as App.Locals,
      url: new URL('http://site.test/hall-of-fame'),
    })

  beforeEach(async () => {
    h.loads = 0
    vi.resetModules()
    ;({ load } = await import('./+page.server'))
  })

  it('works out ties per viewer from one shared copy, and never sends the tie lists', async () => {
    expect((await open('tied')).statRecords[0].viewerTiedOff).toBe(true)
    expect((await open('other')).statRecords[0].viewerTiedOff).toBe(false)
    const guest = await open()
    expect(guest.statRecords[0].viewerTiedOff).toBe(false)
    expect(h.loads).toBe(1)
    expect(JSON.stringify(guest)).not.toMatch(/tied_off|secret/)
  })
})
