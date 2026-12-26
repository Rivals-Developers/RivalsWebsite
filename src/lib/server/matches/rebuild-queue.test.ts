import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  marker: 'start' as string | null,
  background: [] as Promise<unknown>[],
  steps: [] as string[],
  /** Runs inside the live batch step, to edit or stall mid-rebuild. */
  during: null as null | (() => unknown),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      upsert: async (row: { last_run_at: string }) => {
        h.marker = row.last_run_at
        return { error: null }
      },
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { last_run_at: h.marker }, error: null }),
        }),
      }),
    }),
  },
}))
vi.mock('#lib/server/background.ts', () => ({
  runInBackground: (_label: string, task: () => Promise<unknown>) => h.background.push(task()),
}))
vi.mock('#lib/server/cache.ts', () => ({ clearPageCaches: () => h.steps.push('clear') }))
vi.mock('#lib/server/stats/from-matches.ts', () => ({
  refreshLiveBatchesForMatches: async ({ matchIds }: { matchIds: string[] }) => {
    h.steps.push(`live:${matchIds.join()}`)
    const during = h.during
    h.during = null
    await during?.()
  },
}))
vi.mock('#lib/server/stats/all-time.ts', () => ({
  refreshAllTimeBatches: vi.fn(async () => void h.steps.push('all-time')),
}))
vi.mock('#lib/server/records/rebuild.ts', () => ({
  rebuildStatRecords: vi.fn(async () => void h.steps.push('records')),
}))
vi.mock('#lib/server/accolades/season-sync.ts', () => ({
  syncSeasonAccoladesSafely: async ({ seasonIds }: { seasonIds: string[] }) =>
    void h.steps.push(`accolades:${seasonIds.join()}`),
}))

import { refreshAllTimeBatches } from '#lib/server/stats/all-time.ts'
import { queueMatchRebuild } from './rebuild-queue'

const edit = (matchId: string, seasonIds = ['s1']) =>
  queueMatchRebuild({ matchId, adminProfileId: 'admin', seasonIds })
const settled = async () => {
  await Promise.all(h.background)
}

beforeEach(() => {
  h.background = []
  h.steps = []
  h.during = null
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T00:00:00Z') })
})

it('returns before the rebuild finishes, then drops pages cached meanwhile', async () => {
  let finish!: () => void
  h.during = () => new Promise<void>((resolve) => (finish = resolve))
  await edit('m1')
  await vi.waitFor(() => expect(h.steps).toEqual(['live:m1']))

  finish()
  await settled()
  expect(h.steps).toEqual(['live:m1', 'all-time', 'records', 'accolades:s1', 'clear'])
})

it('never overlaps rebuilds: an edit made during one waits for the next pass', async () => {
  h.during = () => {
    vi.setSystemTime(Date.now() + 1000)
    return edit('m2', ['s2'])
  }
  await edit('m1')
  await settled()
  await settled()
  expect(h.steps).toEqual([
    ...['live:m1', 'all-time', 'records', 'accolades:s1', 'clear'],
    ...['live:m1,m2', 'all-time', 'records', 'accolades:s1,s2', 'clear'],
  ])
})

it('runs again when another instance edited a match meanwhile, and only then', async () => {
  h.during = () => void (h.marker = 'moved elsewhere')
  await edit('m1')
  await settled()
  expect(h.steps.filter((step) => step === 'live:m1')).toHaveLength(2)

  h.steps = []
  await edit('m3')
  await settled()
  expect(h.steps.filter((step) => step.startsWith('live'))).toEqual(['live:m3'])
})

it('keeps going when one step fails, and leaves accolades alone without a season', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.mocked(refreshAllTimeBatches).mockRejectedValueOnce(new Error('down'))
  await edit('m1', [])
  await settled()
  expect(h.steps).toEqual(['live:m1', 'records', 'clear'])
  expect(log).toHaveBeenCalledOnce()
  log.mockRestore()
})
