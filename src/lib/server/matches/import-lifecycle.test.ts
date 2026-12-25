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
}))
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

type Saved = {
  p_match_id: string
  p_result: Record<string, unknown>
  p_metadata: Record<string, unknown>
  p_maps: Record<string, unknown>[]
  p_map_stats: Record<string, unknown>[]
  p_totals: Record<string, unknown>[]
  p_batch: Record<string, unknown> | null
  p_new_match: Record<string, unknown> | null
}
/** Calls to `apply_match_import`, the only thing an import may write a result with. */
let saves: Saved[]
/** Any other write to the match, its maps or its stats. */
let strayWrites: string[]
let existing: (typeof match)[]
let reassignments: Record<string, unknown>[]
let saveFailure: { code: string; message: string } | null

beforeEach(() => {
  saves = []
  strayWrites = []
  existing = [match]
  reassignments = []
  saveFailure = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
  dbFetch.mockReset()
  dbFetch.mockImplementation(async (input, init) => {
    const table = String(input).split('?')[0].split('/').at(-1)
    const method = init?.method ?? 'GET'
    if (table === 'apply_match_import') {
      saves.push(JSON.parse(String(init?.body)))
      return saveFailure
        ? Response.json(saveFailure, { status: 400 })
        : new Response(null, { status: 204 })
    }
    if (method !== 'GET' && table !== 'match_streams') strayWrites.push(`${method} ${table}`)
    if (table === 'matches') return Response.json(existing)
    if (table === 'match_stat_reassignments') return Response.json(reassignments)
    return Response.json([])
  })
})

it.each([match.id, undefined])('preserves BO1 on a series import (target %s)', async (target) => {
  const result = await importCompletedSeries({
    payload: { ...series, targetMatchId: target },
    adminProfileId: 'admin',
  })

  expect(await result.json()).toMatchObject({ matchId: match.id, teamAScore: 1, teamBScore: 0 })
  expect(saves).toHaveLength(1)
  expect(saves[0]).toMatchObject({ p_match_id: match.id, p_new_match: null })
  expect(saves[0].p_result).not.toHaveProperty('best_of')
  expect(strayWrites).toEqual([])
})

it('sets the requested format when a series import creates a match', async () => {
  existing = []
  await importCompletedSeries({
    payload: { ...series, bestOf: 1 },
    adminProfileId: 'admin',
  })

  expect(saves[0].p_new_match).toMatchObject({ id: saves[0].p_match_id, best_of: 1 })
  expect(strayWrites).toEqual([])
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
  expect(saves).toHaveLength(1)
  expect(saves[0]).toMatchObject({ p_match_id: match.id, p_new_match: null })
  expect(saves[0].p_result).not.toHaveProperty('best_of')
  expect(strayWrites).toEqual([])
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
    expect(saves).toEqual([])
  }
)

it('rejects a conflicting format before a no-show import writes', async () => {
  await expect(
    importNoShowForfeit({ payload: { ...noShow, bestOf: 3 }, adminProfileId: 'admin' })
  ).rejects.toMatchObject({ status: 409, body: { message: expect.stringContaining('BO1') } })
  expect(saves).toEqual([])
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
  expect(saves).toEqual([])
})

it('sends the maps, stats, totals and score in one save', async () => {
  const profile_id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const map = { ...matchup, teamARounds: 13, teamBRounds: 10 }
  const player = { player_name: 'P1', profile_id, kills: 20 }
  await importCompletedSeries({
    payload: {
      stage: match.stage,
      maps: [
        { ...map, playerRows: [player] },
        { ...map, playerRows: [{ ...player, kills: 10 }] },
      ],
    },
    adminProfileId: 'admin',
  })

  const [save] = saves
  expect(save.p_maps.map((m) => m.map_order)).toEqual([1, 2])
  expect(save.p_map_stats.map((r) => r.match_map_id)).toEqual(save.p_maps.map((m) => m.id))
  expect(save.p_totals).toMatchObject([{ profile_id, team_id: match.team_a_id, kills: 30 }])
  expect(save.p_result).toMatchObject({ team_a_score: 2, winner_team_id: match.team_a_id })
  expect(save.p_batch).toMatchObject({ id: save.p_metadata.latest_map_import_batch_id })
})

it('credits a reassigned player in both the map stats and the totals', async () => {
  const profile_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  reassignments = [{ id: 'r', match_id: match.id, puuid: null, player_name: 'P1', profile_id }]
  await importCompletedSeries({ payload: series, adminProfileId: 'admin' })

  expect(saves[0].p_map_stats).toMatchObject([{ player_name: 'P1', profile_id }])
  expect(saves[0].p_totals).toMatchObject([{ profile_id }])
})

it('clears the maps and stats of a match recorded as a no-show', async () => {
  await importNoShowForfeit({ payload: noShow, adminProfileId: 'admin' })
  expect(saves[0]).toMatchObject({ p_maps: [], p_map_stats: [], p_totals: [], p_batch: null })
  expect(saves[0].p_metadata).toMatchObject({
    forfeit: { kind: 'no_show', forfeiting_team_id: match.team_b_id },
  })
})

it.each([
  ['23503', 500],
  ['P0002', 409],
])('reports a failed save (%s) without writing anything else', async (code, status) => {
  saveFailure = { code, message: 'refused' }
  await expect(
    importCompletedSeries({ payload: series, adminProfileId: 'admin' })
  ).rejects.toMatchObject({ status })
  expect(strayWrites).toEqual([])
})
