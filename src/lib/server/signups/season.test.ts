import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

const http = vi.hoisted(() => ({ requests: 0, status: 200, rows: [] as unknown[] }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: createClient('http://db.test', 'key', {
    global: {
      fetch: async () => {
        http.requests++
        return Response.json(http.status === 200 ? http.rows : {}, { status: http.status })
      },
    },
  }),
}))

import { loadSignupSeason } from './season'

const season = (code: string, fields: object) => ({
  id: code,
  code,
  name: code,
  kind: 'rivals',
  signups_open: false,
  is_active: false,
  calculator_opens_at: null,
  ...fields,
})

describe('loadSignupSeason', () => {
  beforeEach(() => Object.assign(http, { requests: 0, status: 200, rows: [] }))

  it('prefers the season flagged open, in one read', async () => {
    http.rows = [season('s5', { is_active: true }), season('s6', { signups_open: true })]
    expect(await loadSignupSeason()).toEqual({
      id: 's6',
      code: 's6',
      name: 's6',
      calculator_opens_at: null,
    })
    expect(http.requests).toBe(1)
  })

  it('falls back to the active season in the same read', async () => {
    http.rows = [season('s5', { is_active: true })]
    expect((await loadSignupSeason())?.code).toBe('s5')
    expect(http.requests).toBe(1)
  })

  it('never uses an active external event', async () => {
    http.rows = [season('ext', { is_active: true, kind: 'external' })]
    expect(await loadSignupSeason()).toBeNull()
  })

  it('is null when the read fails', async () => {
    http.status = 400
    expect(await loadSignupSeason()).toBeNull()
  })
})
