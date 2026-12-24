import { beforeEach, expect, it, vi } from 'vitest'
import type { VetoRun } from '#lib/matches/veto.ts'
import { POST } from '../../../routes/api/matches/[id]/report/+server'

const { from, applySubmission, evaluateSubmission } = vi.hoisted(() => ({
  from: vi.fn(),
  applySubmission: vi.fn(),
  evaluateSubmission: vi.fn(),
}))
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from } }))
vi.mock('#lib/server/discord/announce.ts', () => ({
  inBackground: vi.fn(),
  postAdminAlert: vi.fn(),
  postMatchResult: vi.fn(),
}))
vi.mock('#lib/server/auth/profile.ts', () => ({
  requireProfile: vi.fn(async () => ({ id: 'captain', role: 'user' })),
  assertCanParticipate: vi.fn(),
}))
vi.mock('#lib/server/matches/reports.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./reports')>()),
  loadReportableMatch: vi.fn(async () => ({
    id: 'match',
    status: 'scheduled',
    scheduled_at: '2026-11-29T00:00:00Z',
  })),
  captainTeamForMatch: vi.fn(async () => 'a'),
  applySubmission,
  evaluateSubmission,
}))

beforeEach(() => {
  from.mockReset()
  evaluateSubmission.mockReset()
  applySubmission.mockReset()
})

it.each([
  { conflict: false, title: 'saves an off-site log before a tracker import closes the match' },
  {
    conflict: true,
    title: 'returns a conflict when another log is saved during tracker evaluation',
  },
])('$title', async ({ conflict }) => {
  const metadata = { map_vetoes: ['Alpha bans Haven'] }
  const concurrentMetadata = { map_vetoes: ['Alpha bans Bind'] }
  let current = {
    metadata,
    veto_run: {
      runId: 'unfinished',
      bestOf: 1,
      pool: ['Haven', 'Lotus'],
      teamAId: 'a',
      teamBId: 'b',
      flippedAt: '2026-11-29T00:00:00Z',
      actions: [],
    } as VetoRun | null,
    veto_revision: 3,
  }
  const storedLines = ['Alpha bans Lotus']
  const report = vi.fn().mockReturnThis()
  applySubmission.mockImplementationOnce(async () => {
    expect(current.veto_run).toBeNull()
    expect(current.metadata.map_vetoes).toEqual(storedLines)
  })
  evaluateSubmission.mockImplementationOnce(async () => {
    if (conflict) current = { ...current, metadata: concurrentMetadata, veto_revision: 4 }
    return { series: { preview: {} }, reviewReasons: [] }
  })
  const update = vi.fn()
  from.mockImplementation((table: string) => {
    if (table === 'match_reports') {
      return {
        insert: report,
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: { id: 'report' }, error: null }),
      }
    }
    expect(table).toBe('matches')
    const filters = new Map<string, unknown>()
    let patch: Partial<typeof current> = {}
    return {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn(function (this: unknown, key: string, value: unknown) {
        filters.set(key, value)
        return this
      }),
      update: update.mockImplementation(function (this: unknown, fields: typeof patch) {
        patch = fields
        return this
      }),
      maybeSingle: vi.fn(async () => {
        if (!filters.has('veto_revision')) return { data: current, error: null }
        const matches =
          filters.get('metadata') === JSON.stringify(current.metadata) &&
          filters.get('veto_revision') === current.veto_revision
        if (matches) current = { ...current, ...patch, veto_revision: current.veto_revision + 1 }
        return { data: matches ? { id: 'match' } : null, error: null }
      }),
    }
  })

  const event = {
    locals: { user: { sub: 'captain' } },
    params: { id: 'match' },
    request: new Request('http://localhost/api/matches/match/report', {
      method: 'POST',
      body: JSON.stringify({ input: 'tracker-link', veto: 'Alpha bans Lotus' }),
    }),
  } as Parameters<typeof POST>[0]
  if (conflict) {
    await expect(POST(event)).rejects.toMatchObject({
      status: 409,
      body: { message: 'The veto changed. Refresh and try again.' },
    })
    expect(current.metadata).toEqual(concurrentMetadata)
    expect(applySubmission).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
  } else {
    const response = await POST(event)
    expect(await response.json()).toMatchObject({ success: true, outcome: 'applied' })
    expect(applySubmission).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ veto_lines: storedLines }))
  }
  expect(update).toHaveBeenCalledWith({ metadata: { map_vetoes: storedLines }, veto_run: null })
})
