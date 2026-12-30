import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  background: [] as Promise<unknown>[],
  stored: [] as Array<{ puuid: string; rank: string }>,
  refresh: vi.fn(),
  upsert: vi.fn(async (..._args: unknown[]) => 1),
  queue: vi.fn(async (..._args: unknown[]) => {}),
  importSeries: vi.fn(),
  saveStart: vi.fn(async (..._args: unknown[]) => ({ error: null })),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ in: async () => ({ data: h.stored, error: null }) }) }),
      update: (values: unknown) => ({
        eq: (_column: string, id: string) => h.saveStart(id, values),
      }),
    }),
  },
}))
vi.mock('#lib/server/background.ts', () => ({
  runInBackground: (_label: string, task: () => Promise<unknown>) =>
    h.background.push(task().catch(() => {})),
}))
vi.mock('#lib/server/players/riot-ranks.ts', () => ({ refreshSeasonRanks: h.refresh }))
vi.mock('#lib/server/players/riot-identities.ts', () => ({ upsertRiotIdentities: h.upsert }))
vi.mock('#lib/server/matches/rebuild-queue.ts', () => ({ queueMatchRebuild: h.queue }))
vi.mock('#lib/server/matches/import-lifecycle.ts', () => ({
  importCompletedSeries: h.importSeries,
}))
vi.mock('#lib/server/imports/puuid-backfill.ts', () => ({
  backfillRiotAccountPuuids: async () => {},
}))
vi.mock('#lib/server/imports/matching.ts', () => ({}))
vi.mock('#lib/server/matches/subs.ts', () => ({}))
vi.mock('#lib/server/seasons/resolve.ts', () => ({}))
vi.mock('#lib/server/riot/henrik.ts', () => ({ RiotLookupError: class extends Error {} }))
vi.mock('#lib/server/riot/match.ts', () => ({ MATCH_REGIONS: ['na'] }))

import { commitRiotSeries, type PreparedSeries } from './riot-series'

const series = {
  seasonId: 's1',
  seriesMaps: [],
  matches: [
    {
      matchId: 'riot1',
      startedAt: '2026-12-01T00:00:00Z',
      players: [
        { puuid: 'p1', name: 'Ace', tag: 'NA1', riotId: 'Ace#NA1' },
        { puuid: 'p2', name: 'Bo', tag: 'NA1', riotId: 'Bo#NA1' },
      ],
    },
  ],
} as unknown as PreparedSeries
const commit = () => commitRiotSeries(series, { stage: 'regular', importerProfileId: 'admin' })

beforeEach(() => {
  h.background = []
  h.stored = [{ puuid: 'p1', rank: 'Gold 1' }]
  vi.clearAllMocks()
  h.importSeries.mockImplementation(async () =>
    Response.json({ matchId: 'm1', bestOf: 3, teamAScore: 2, teamBScore: 0 })
  )
})

it('answers before the rank lookups finish, then fills the new ranks in', async () => {
  let finish!: (ranks: Map<string, string>) => void
  h.refresh.mockReturnValue(new Promise((resolve) => (finish = resolve)))

  await expect(commit()).resolves.toMatchObject({ matchId: 'm1', teamAScore: 2 })
  expect(h.upsert).toHaveBeenCalledTimes(1)
  expect(h.queue).not.toHaveBeenCalled()

  finish(new Map([['p1', 'Gold 2']]))
  await Promise.all(h.background)
  expect(h.upsert).toHaveBeenLastCalledWith(
    [expect.objectContaining({ puuid: 'p1', rank: 'Gold 2' })],
    { playedAt: '2026-12-01T00:00:00.000Z' }
  )
  expect(h.queue).toHaveBeenCalledExactlyOnceWith({
    matchId: 'm1',
    adminProfileId: 'admin',
    seasonIds: [],
  })
})

it('saves when the first map really started, for pick’ems', async () => {
  h.refresh.mockResolvedValue(new Map())
  await commit()
  await Promise.all(h.background)
  expect(h.saveStart).toHaveBeenCalledExactlyOnceWith('m1', {
    started_at: '2026-12-01T00:00:00.000Z',
  })
})

it('skips the second rebuild when no rank changed', async () => {
  h.refresh.mockResolvedValue(new Map([['p1', 'Gold 1']]))
  await commit()
  await Promise.all(h.background)
  expect(h.queue).not.toHaveBeenCalled()
})

it('looks no ranks up when the import fails, and a failed lookup leaves the import alone', async () => {
  h.refresh.mockRejectedValue(new Error('rate limited'))
  await expect(commit()).resolves.toMatchObject({ matchId: 'm1' })
  await Promise.all(h.background)
  expect(h.queue).not.toHaveBeenCalled()

  h.refresh.mockClear()
  h.importSeries.mockRejectedValue(new Error('bad import'))
  await expect(commit()).rejects.toThrow('bad import')
  expect(h.refresh).not.toHaveBeenCalled()
})
