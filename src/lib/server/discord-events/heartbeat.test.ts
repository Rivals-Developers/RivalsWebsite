import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  dev: false,
  row: null as { last_run_at: string } | null,
  readError: null as { message: string } | null,
  reads: 0,
  saved: [] as unknown[],
  pending: [] as Promise<unknown>[],
}))
vi.mock('$app/env', () => ({
  get dev() {
    return h.dev
  },
}))
vi.mock('$env/dynamic/private', () => ({ env: {} }))
vi.mock('@vercel/functions', () => ({ waitUntil: (p: Promise<unknown>) => h.pending.push(p) }))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      upsert: async (row: unknown) => (h.saved.push(row), { error: null }),
      select: () => ({
        eq: () => ({
          maybeSingle: async () => (h.reads++, { data: h.row, error: h.readError }),
        }),
      }),
    }),
  },
}))

import { __resetWatch, recordSyncRun, watchSync } from './heartbeat'

const NOW = Date.parse('2026-12-25T18:00:00Z')
const MINUTE = 60_000
const ranAgo = (ms: number) => ({ last_run_at: new Date(NOW - ms).toISOString() })
const errors = vi.spyOn(console, 'error')
const warnings = vi.spyOn(console, 'warn')

async function watch(pathname = '/', now = NOW) {
  watchSync(pathname, now)
  await Promise.all(h.pending)
}

beforeEach(() => {
  __resetWatch()
  Object.assign(h, { dev: false, row: null, readError: null, reads: 0, saved: [], pending: [] })
  errors.mockReset().mockImplementation(() => {})
  warnings.mockReset().mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())

it('alerts once the sync has been quiet for 10 minutes', async () => {
  h.row = ranAgo(10 * MINUTE)
  await watch()
  expect(errors).toHaveBeenCalledWith(expect.stringContaining('The Discord sync has stopped'))
})

it.each([
  ['a recent run', ranAgo(10 * MINUTE - 1), null],
  ['no record, as when the sync was never set up', null, null],
  ['a failed read', null, { message: 'offline' }],
])('does not alert for %s', async (_name, row, readError) => {
  Object.assign(h, { row, readError })
  await watch()
  expect(h.reads).toBe(1)
  expect(errors).not.toHaveBeenCalled()
  expect(warnings).toHaveBeenCalledTimes(readError ? 1 : 0)
})

it('looks at most every 5 minutes', async () => {
  await watch('/', NOW)
  await watch('/', NOW + 5 * MINUTE - 1)
  expect(h.reads).toBe(1)
  await watch('/', NOW + 5 * MINUTE)
  expect(h.reads).toBe(2)
})

it('ignores the sync itself, so its first run after an outage does not alert', async () => {
  h.row = ranAgo(60 * MINUTE)
  await watch('/api/discord/sync')
  expect(h.reads).toBe(0)
})

it('does nothing on a dev server', async () => {
  h.dev = true
  await watch()
  expect(h.reads).toBe(0)
})

it('records when the sync ran', async () => {
  vi.useFakeTimers({ now: NOW })
  await recordSyncRun()
  expect(h.saved).toEqual([{ name: 'discord-sync', last_run_at: '2026-12-25T18:00:00.000Z' }])
})
