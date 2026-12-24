import { beforeEach, expect, it, vi } from 'vitest'
import { importCompletedSeries, importNoShowForfeit, previewImportFormat } from './import-lifecycle'

const { dbFetch } = vi.hoisted(() => ({ dbFetch: vi.fn<typeof fetch>() }))
vi.mock('#lib/supabase/admin.ts', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  return {
    supabaseAdmin: createClient('http://127.0.0.1:54321', 'test-key', {
      auth: { persistSession: false },
      global: { fetch: dbFetch },
    }),
  }
})
vi.mock('#lib/server/imports/matching.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../imports/matching')>()),
  getApprovedTeamsForImports: vi.fn(async () => teams),
  getProfilesForImports: vi.fn(async () => []),
  getRiotAccountsForImports: vi.fn(async () => []),
  rebuildPlayerMatchStats: vi.fn(),
}))
vi.mock('./reassignments', () => ({ applyMatchStatReassignments: vi.fn() }))
vi.mock('./refresh-derived', () => ({ refreshDerivedDataForMatch: vi.fn(async () => []) }))
vi.mock('#lib/server/seasons/resolve.ts', () => ({
  resolveTargetSeasonId: vi.fn(async () => 'season'),
}))

const teams = [
  { id: 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', name: 'Alpha', tag: 'A' },
  { id: 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb', name: 'Bravo', tag: 'B' },
]
const match = {
  id: 'cccccccc-cccc-4ccc-accc-cccccccccccc',
  team_a_id: teams[0].id,
  team_b_id: teams[1].id,
  best_of: 1,
  scheduled_at: '2026-11-29T00:00:00Z',
  status: 'scheduled',
  metadata: null,
  stage: 'regular',
  season_id: 'season',
}
const matchup = { teamAName: 'Alpha', teamBName: 'Bravo', scheduledAt: match.scheduled_at }
const series = {
  stage: match.stage,
  maps: [{ ...matchup, teamARounds: 13, teamBRounds: 10, playerRows: [{ player_name: 'P1' }] }],
}

let concurrentMetadata: { map_vetoes: string[] } | null
let matchWrites: { method: string; fields: Record<string, unknown> }[]

beforeEach(() => {
  matchWrites = []
  concurrentMetadata = null
  dbFetch.mockReset()
  dbFetch.mockImplementation(async (input, init) => {
    const table = String(input).split('?')[0].split('/').at(-1)
    const method = init?.method ?? 'GET'
    if (table === 'matches') {
      const filters = new URL(String(input)).searchParams
      if (method === 'GET') {
        if (filters.get('select') === 'metadata')
          return Response.json({ metadata: concurrentMetadata })
        return Response.json([match])
      }
      const fields = JSON.parse(String(init?.body))
      matchWrites.push({ method, fields })
      if (method === 'POST') return Response.json(match)
      if (concurrentMetadata && filters.get('metadata') === 'is.null') return Response.json([])
      return Response.json([{ id: match.id }])
    }
    if (table === 'match_maps') {
      if (method === 'GET') return Response.json([])
      if (method === 'POST') return Response.json({ id: 'map' })
    }
    return new Response(null, { status: 204 })
  })
})

it.each([match.id, undefined])('preserves BO1 on a series import (target %s)', async (target) => {
  const result = await importCompletedSeries({
    payload: { ...series, targetMatchId: target },
    adminProfileId: 'admin',
  })

  expect(await result.json()).toMatchObject({ matchId: match.id, teamAScore: 1, teamBScore: 0 })
  expect(matchWrites).toHaveLength(1)
  expect(matchWrites[0]).toMatchObject({ method: 'PATCH', fields: { status: 'completed' } })
  expect(matchWrites[0].fields).not.toHaveProperty('best_of')
})

it('sets the requested format when a series import creates a match', async () => {
  dbFetch.mockResolvedValueOnce(Response.json([]))
  await importCompletedSeries({
    payload: { ...series, bestOf: 1 },
    adminProfileId: 'admin',
  })

  expect(matchWrites[0]).toMatchObject({ method: 'POST', fields: { best_of: 1 } })
})

const noShow = {
  ...matchup,
  stage: match.stage,
  winnerTeamId: match.team_a_id,
  teamAScore: 1,
  teamBScore: 0,
}
it('preserves the existing format when recording a no-show', async () => {
  const result = await importNoShowForfeit({
    payload: noShow,
    adminProfileId: 'admin',
  })

  expect(await result.json()).toMatchObject({ matchId: match.id, teamAScore: 1, teamBScore: 0 })
  expect(matchWrites).toHaveLength(1)
  expect(matchWrites[0]).toMatchObject({ method: 'PATCH', fields: { status: 'completed' } })
  expect(matchWrites[0].fields).not.toHaveProperty('best_of')
})

it.each([match.id, undefined])(
  'rejects a conflicting format before a series import writes (target %s)',
  async (target) => {
    await expect(
      importCompletedSeries({
        payload: { ...series, targetMatchId: target, bestOf: 3 },
        adminProfileId: 'admin',
      })
    ).rejects.toMatchObject({ status: 409, body: { message: expect.stringContaining('BO1') } })
    expect(matchWrites).toEqual([])
  }
)

it('rejects a conflicting format before a no-show import writes', async () => {
  await expect(
    importNoShowForfeit({ payload: { ...noShow, bestOf: 3 }, adminProfileId: 'admin' })
  ).rejects.toMatchObject({ status: 409, body: { message: expect.stringContaining('BO1') } })
  expect(matchWrites).toEqual([])
})

it('returns the existing format in a preview and rejects a changed destination at commit', async () => {
  expect(
    await previewImportFormat(null, teams[0], teams[1], match.scheduled_at, undefined, 1)
  ).toEqual({ matchId: match.id, bestOf: 1 })
  await expect(
    importCompletedSeries({
      payload: series,
      expectedFormat: { matchId: null, bestOf: 3 },
      adminProfileId: 'admin',
    })
  ).rejects.toMatchObject({ status: 409, body: { message: expect.stringContaining('Preview') } })
  expect(matchWrites).toEqual([])
})

it('preserves an off-site veto that was saved while importing results', async () => {
  concurrentMetadata = { map_vetoes: ['Alpha bans Haven'] }
  const result = await importCompletedSeries({ payload: series, adminProfileId: 'admin' })

  expect(await result.json()).toMatchObject({ matchId: match.id })
  expect(matchWrites).toHaveLength(2)
  expect(matchWrites[1]).toMatchObject({
    method: 'PATCH',
    fields: { status: 'completed', metadata: concurrentMetadata },
  })
})
