import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async (input) => {
        const table = new URL(String(input)).pathname.split('/').at(-1)!
        http.paths.push(table)
        return Response.json(table === 'player_directory' ? [{ riot_ids: ['Ace#NA1'] }] : [])
      },
    },
  }),
}))
vi.mock('#lib/server/stats/picker-batches.ts', () => ({
  loadPickerBatches: async () => ({ batches: [], events: [] }),
}))

import { load } from './+page.server'

describe('/stats load', () => {
  it('leaves out columns the table never shows, and reuses the known profile id', async () => {
    const row = { id: 1, player_name: 'Ace', profile_id: 'p1', acs: 250 }
    const page = await load({
      fetch: async () =>
        Response.json({
          batchId: 'b1',
          batch: { id: 'b1' },
          rows: [{ ...row, econ_rating: 60, import_batch_id: 'b1', imported_at: '2026-12-01' }],
        }),
      url: new URL('http://site.test/stats'),
      locals: { session: null, user: { sub: 'me', role: 'user', profileId: 'p1' } },
      cookies: { get: () => undefined, set: () => {}, delete: () => {} },
    } as unknown as Parameters<typeof load>[0])

    expect(page).toMatchObject({
      rows: [{ ...row, profile_name: null }],
      viewer: { profileId: 'p1', riotNames: ['ace#na1', 'ace'] },
    })
    expect(Object.keys((page as { rows: object[] }).rows[0]).sort()).toEqual(
      ['acs', 'id', 'player_name', 'profile_id', 'profile_name'].sort()
    )
    // The one profiles read is the row names; the viewer's own id was already known.
    expect(http.paths.filter((table) => table === 'profiles')).toHaveLength(1)
  })
})
