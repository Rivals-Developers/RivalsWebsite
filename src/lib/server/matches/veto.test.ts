import { beforeEach, expect, it, vi } from 'vitest'
import {
  changeVeto,
  loadVeto,
  loadVetoImportState,
  loadVetoMatch,
  updateImportedVeto,
  vetoActorFor,
  type VetoMatch,
} from './veto'
import { loadWritableMatchVeto, saveMatchVeto } from './veto-metadata'

const { from } = vi.hoisted(() => ({ from: vi.fn() }))
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from } }))

function query() {
  const builder = {
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    limit: vi.fn(),
    maybeSingle: vi.fn().mockReturnThis(),
    overrideTypes: vi.fn(),
  }
  from.mockReturnValueOnce(builder)
  return builder
}

beforeEach(() => from.mockReset())

it('isolates a missing live schema and preserves legacy Discord reads', async () => {
  const missingColumn = { data: null, error: { code: '42703' } }
  query().overrideTypes.mockResolvedValueOnce(missingColumn)
  await expect(loadVetoMatch('match')).rejects.toMatchObject({ status: 503 })

  query().maybeSingle.mockResolvedValueOnce(missingColumn)
  const legacy = query()
  const metadata = { map_vetoes: ['Alpha bans Haven'] }
  legacy.maybeSingle.mockResolvedValueOnce({ data: { metadata }, error: null })
  await expect(loadVetoImportState('match')).resolves.toEqual({
    source: 'legacy',
    lines: metadata.map_vetoes,
    metadata,
    revision: null,
  })
  expect(legacy.select).toHaveBeenCalledWith('metadata')
})

it('treats a completed site run as site-owned even when legacy lines match', async () => {
  const map = 'Lotus'
  const metadata = { map_vetoes: ['Lotus decider · Alpha starts Defender'] }
  query().maybeSingle.mockResolvedValueOnce({
    error: null,
    data: {
      metadata,
      veto_revision: 5,
      veto_run: {
        runId: 'run',
        bestOf: 1,
        pool: [map],
        teamAId: 'a',
        teamBId: 'b',
        flippedAt: '2026-11-29T00:00:00Z',
        actions: [
          { order: 0, kind: 'decider', teamId: 'a', map, side: null },
          { order: 1, kind: 'side', teamId: 'a', map, side: 'Defender' },
        ],
      },
    },
  })
  await expect(loadVetoImportState('match')).resolves.toMatchObject({
    source: 'site',
    lines: metadata.map_vetoes,
    revision: 5,
  })
})

it('guards a Discord replace against changes to both the veto and match metadata', async () => {
  const conflict = query()
  conflict.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
  const metadata = { map_vetoes: ['Alpha bans Haven'], note: 'Keep this' }
  const updated = await updateImportedVeto(
    'match',
    { source: 'legacy', lines: metadata.map_vetoes, metadata, revision: 5 },
    ['Alpha bans Lotus']
  )

  expect(updated).toBe(false)
  expect(conflict.eq.mock.calls).toEqual([
    ['id', 'match'],
    ['metadata', JSON.stringify(metadata)],
    ['veto_revision', 5],
  ])
  expect(conflict.update).toHaveBeenCalledWith({
    metadata: { ...metadata, map_vetoes: ['Alpha bans Lotus'] },
  })
})

it('returns an unavailable veto at the match revision when an imported log already exists', async () => {
  const lines = ['Alpha bans Haven']
  expect(
    loadVeto({
      id: 'match',
      status: 'scheduled',
      team_a_id: 'a',
      team_b_id: 'b',
      season: { metadata: { map_pool: POOL } },
      best_of: 1,
      scheduled_at: '2026-11-29T00:00:00Z',
      metadata: { map_vetoes: lines },
      veto_run: null,
      veto_prep: {},
      veto_revision: 8,
    })
  ).toEqual({ revision: 8, veto: null, completed: null, legacy: lines })
  expect(from).not.toHaveBeenCalled()
})

const readyMatch = (over: Partial<VetoMatch> = {}): VetoMatch => ({
  id: 'match',
  status: 'scheduled',
  team_a_id: 'a',
  team_b_id: 'b',
  season: { metadata: { map_pool: POOL } },
  best_of: 1,
  scheduled_at: '2026-11-29T00:00:00Z',
  metadata: null,
  veto_run: null,
  veto_prep: {},
  veto_revision: 3,
  ...over,
})
const POOL = ['Haven', 'Lotus', 'Bind', 'Split', 'Pearl', 'Abyss', 'Ascent']

function readyQueries() {
  const write = query()
  write.maybeSingle.mockResolvedValueOnce({ data: { veto_revision: 4 }, error: null })
  return write
}

it('does not open the veto on read: it waits for the ready check', async () => {
  const { veto } = loadVeto(readyMatch())
  expect(veto).toMatchObject({ run: null, prep: { ready: [] }, notice: null })
  expect(from).not.toHaveBeenCalled()
})

it('leaves rotated-out season maps out of the veto pool', () => {
  const season = { metadata: { map_pool: [...POOL, 'Breeze'], map_pool_retired: ['Breeze'] } }
  const { veto } = loadVeto(readyMatch({ season }))
  expect(veto?.pool).toEqual(POOL)
})

const resetMatch = () =>
  readyMatch({
    veto_run: {
      runId: 'run',
      bestOf: 1,
      pool: ['Lotus'],
      teamAId: 'a',
      teamBId: 'b',
      flippedAt: '2026-11-29T00:00:00Z',
      actions: [],
    },
  })
const reset = { op: 'reset', revision: 3, runId: 'run' } as const
const adminActor = { teamId: null, captainTeamId: null, isAdmin: true }

it('rejects an opener chosen against the previous season pool revision', async () => {
  await expect(
    changeVeto(
      readyMatch({ veto_revision: 4, season: { metadata: { map_pool: ['Lotus'] } } }),
      { op: 'first', revision: 3, firstTeamId: 'a' },
      adminActor
    )
  ).rejects.toMatchObject({ status: 409 })
  expect(from).not.toHaveBeenCalled()
})

it('returns the current season pool and audit details when resetting a run', async () => {
  const write = readyQueries()

  await expect(changeVeto(resetMatch(), reset, adminActor)).resolves.toMatchObject({
    state: { revision: 4, veto: { run: null, pool: POOL, prep: { ready: [] } } },
    audit: { actionType: 'match_veto_reset' },
  })
  expect(write.eq).toHaveBeenCalledWith('veto_revision', 3)
  expect(from.mock.calls).toEqual([['matches']])
})

it('flips the coin once both captains are ready, then the winner picks who bans first', async () => {
  const actor = { teamId: 'a', captainTeamId: 'a', isAdmin: false }
  const first = readyQueries()
  const one = await changeVeto(
    readyMatch(),
    { op: 'ready', revision: 3, teamId: 'a', ready: true },
    actor
  )
  expect(first.update).toHaveBeenCalledWith({
    veto_run: null,
    veto_prep: { ready: ['a'], standIns: {}, coinWinnerId: null },
  })
  expect(one.state.veto).toMatchObject({ run: null, prep: { ready: ['a'] } })

  const second = readyQueries()
  await changeVeto(
    readyMatch({ veto_prep: { ready: ['a'], standIns: {} } }),
    { op: 'ready', revision: 3, teamId: 'b', ready: true },
    { teamId: 'b', captainTeamId: 'b', isAdmin: false }
  )
  const flipped = second.update.mock.calls[0][0]
  expect(flipped.veto_run).toBeNull()
  const winner: string = flipped.veto_prep.coinWinnerId
  const loser = winner === 'a' ? 'b' : 'a'
  expect(['a', 'b']).toContain(winner)

  const prep = { ready: ['a', 'b'], standIns: {}, coinWinnerId: winner }
  await expect(
    changeVeto(
      readyMatch({ veto_prep: prep }),
      { op: 'first', revision: 3, firstTeamId: loser },
      { teamId: loser, captainTeamId: loser, isAdmin: false }
    )
  ).rejects.toMatchObject({ status: 403 })

  const third = readyQueries()
  const started = await changeVeto(
    readyMatch({ veto_prep: prep }),
    { op: 'first', revision: 3, firstTeamId: loser },
    { teamId: winner, captainTeamId: winner, isAdmin: false }
  )
  const run = third.update.mock.calls[0][0].veto_run
  expect(run).toMatchObject({ teamAId: loser, teamBId: winner })
  expect(third.update.mock.calls[0][0].veto_prep).toEqual({
    ready: [],
    standIns: {},
    coinWinnerId: winner,
  })
  expect(started.state.veto?.run?.runId).toBe(run.runId)
})

it('refuses a captain readying the other team', async () => {
  await expect(
    changeVeto(
      readyMatch(),
      { op: 'ready', revision: 3, teamId: 'b', ready: true },
      {
        teamId: 'a',
        captainTeamId: 'a',
        isAdmin: false,
      }
    )
  ).rejects.toMatchObject({ status: 403 })
})

it('revokes an assigned stand-in after roster removal', async () => {
  const captain = query()
  captain.in.mockResolvedValueOnce({ data: [], error: null })
  const roster = query()
  roster.limit.mockResolvedValueOnce({ data: [], error: null })
  await expect(
    vetoActorFor('player', readyMatch({ veto_prep: { standIns: { a: 'player' } } }))
  ).resolves.toEqual({ teamId: null, captainTeamId: null })
  expect(roster.eq).toHaveBeenCalledWith('team_id', 'a')
})

it('treats an unfinished site run as owned and refuses imported writes', async () => {
  query().maybeSingle.mockResolvedValueOnce({
    data: { metadata: null, veto_revision: 2, veto_run: { actions: [] } },
    error: null,
  })
  const current = await loadVetoImportState('match')
  expect(current?.source).toBe('site')
  expect(await updateImportedVeto('match', current!, ['a bans Haven'])).toBe(false)
  expect(from).toHaveBeenCalledTimes(1)
})

it('rejects completed site veto logs and concurrent completion', async () => {
  const completed = {
    bestOf: 1,
    pool: ['Lotus'],
    teamAId: 'a',
    teamBId: 'b',
    actions: [
      { order: 0, kind: 'decider', teamId: 'a', map: 'Lotus', side: null },
      { order: 1, kind: 'side', teamId: 'a', map: 'Lotus', side: 'Defender' },
    ],
  }
  query().maybeSingle.mockResolvedValueOnce({
    data: { metadata: null, veto_run: completed, veto_revision: 3 },
    error: null,
  })
  await expect(loadWritableMatchVeto('match')).rejects.toMatchObject({ status: 409 })

  query().maybeSingle.mockResolvedValueOnce({
    data: { metadata: null, veto_run: null, veto_revision: 3 },
    error: null,
  })
  const current = await loadWritableMatchVeto('match')
  const write = query()
  write.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
  await expect(saveMatchVeto('match', current, ['Alpha bans Lotus'])).rejects.toMatchObject({
    status: 409,
  })
  expect(write.eq).toHaveBeenCalledWith('veto_revision', 3)
})

it('allows a captain log when live veto columns are absent', async () => {
  query().maybeSingle.mockResolvedValueOnce({ data: null, error: { code: '42703' } })
  query().maybeSingle.mockResolvedValueOnce({ data: { metadata: null }, error: null })
  const current = await loadWritableMatchVeto('match')
  const write = query()
  write.maybeSingle.mockResolvedValueOnce({ data: { id: 'match' }, error: null })
  await expect(saveMatchVeto('match', current, ['Alpha bans Lotus'])).resolves.toBeUndefined()
  expect(write.is).toHaveBeenCalledWith('metadata', null)
})

it('shows structured history instead of legacy text after the match closes', async () => {
  const run = {
    runId: 'run',
    bestOf: 1,
    pool: ['Lotus'],
    teamAId: 'a',
    teamBId: 'b',
    flippedAt: '',
    actions: [
      {
        order: 0,
        kind: 'decider' as const,
        teamId: 'a',
        map: 'Lotus',
        side: null,
        byAdmin: false,
        auto: true,
      },
      {
        order: 1,
        kind: 'side' as const,
        teamId: 'a',
        map: 'Lotus',
        side: 'Defender' as const,
        byAdmin: false,
        auto: false,
      },
    ],
  }
  expect(
    loadVeto(
      readyMatch({ status: 'completed', veto_run: run, metadata: { map_vetoes: ['old text'] } })
    )
  ).toMatchObject({ veto: null, completed: run.actions, legacy: [] })
  expect(
    loadVeto(
      readyMatch({ veto_run: { ...run, actions: [] }, metadata: { map_vetoes: ['old text'] } })
    )
  ).toMatchObject({ completed: null, legacy: [] })
  expect(
    loadVeto(
      readyMatch({
        status: 'completed',
        veto_run: { ...run, actions: [] },
        metadata: { map_vetoes: ['old text'] },
      })
    )
  ).toMatchObject({ veto: null, completed: null, legacy: ['old text'] })
})
