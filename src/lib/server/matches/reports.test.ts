import { beforeEach, describe, expect, it, vi } from 'vitest'

// A table-backed Supabase fake: filters really filter, and every write is logged
// so a test can assert that a refused submission wrote nothing.
const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>
  type Write = { table: string; op: 'insert' | 'update'; values: Row; ids: unknown[] }
  const state = {
    tables: {} as Record<string, Row[]>,
    writes: [] as Write[],
    fail: {} as Record<string, { message: string }>,
  }
  // Supports the PostgREST shapes reports.ts uses: `col.eq.v` and `col.like.pattern` (* wildcard).
  function orFilter(expr: string): (r: Row) => boolean {
    const terms = expr.split(',').map((term) => {
      const [col, op, ...rest] = term.split('.')
      const value = rest.join('.')
      if (op === 'eq') return (r: Row) => r[col] === value
      if (op === 'like') {
        const re = new RegExp(
          `^${value
            .split('*')
            .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('.*')}$`
        )
        return (r: Row) => re.test(String(r[col] ?? ''))
      }
      throw new Error(`fake does not support or-term ${term}`)
    })
    return (r) => terms.some((t) => t(r))
  }
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'insert' | 'update' = 'select'
    let values: Row = {}
    let single: 'one' | 'maybe' | null = null
    let head = false
    const q = {
      select(_cols?: string, opts?: { head?: boolean; count?: string }) {
        head = !!opts?.head
        return q
      },
      insert(v: Row) {
        mode = 'insert'
        values = v
        return q
      },
      update(v: Row) {
        mode = 'update'
        values = v
        return q
      },
      eq(c: string, v: unknown) {
        filters.push((r) => r[c] === v)
        return q
      },
      neq(c: string, v: unknown) {
        filters.push((r) => r[c] !== v)
        return q
      },
      in(c: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[c]))
        return q
      },
      is(c: string, v: unknown) {
        filters.push((r) => (r[c] ?? null) === v)
        return q
      },
      gt(c: string, v: unknown) {
        filters.push((r) => (r[c] as number) > (v as number))
        return q
      },
      or(expr: string) {
        filters.push(orFilter(expr))
        return q
      },
      order() {
        return q
      },
      limit() {
        return q
      },
      maybeSingle() {
        single = 'maybe'
        return q
      },
      single() {
        single = 'one'
        return q
      },
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        return run().then(resolve, reject)
      },
    }
    async function run() {
      const rows = (state.tables[table] ??= [])
      const matched = rows.filter((r) => filters.every((f) => f(r)))
      const failure = state.fail[`${table}.${mode}`]
      if (failure) return { data: null, error: failure }
      if (mode === 'insert') {
        const row = { id: `${table}-${rows.length + 1}`, ...values }
        rows.push(row)
        state.writes.push({ table, op: 'insert', values: row, ids: [row.id] })
        return { data: single ? row : [row], error: null }
      }
      if (mode === 'update') {
        for (const r of matched) Object.assign(r, values)
        if (matched.length) {
          state.writes.push({ table, op: 'update', values, ids: matched.map((r) => r.id) })
        }
        return { data: matched, error: null }
      }
      if (head) return { data: null, count: matched.length, error: null }
      if (single === 'one') {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'no rows' } }
      }
      if (single === 'maybe') return { data: matched[0] ?? null, error: null }
      return { data: matched, error: null }
    }
    return q
  }
  return { state, supabaseAdmin: { from } }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: fake.supabaseAdmin }))

const events = vi.hoisted(() => ({ notifyMatchResult: vi.fn(async () => {}) }))
vi.mock('#lib/server/notifications/events.ts', () => events)

// Riot fetches are the slow, external part: stub them and keep the real id parser.
const riot = vi.hoisted(() => ({
  prepareRiotSeries: vi.fn(),
  commitRiotSeries: vi.fn(),
}))
vi.mock('#lib/server/matches/riot-series.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#lib/server/matches/riot-series.ts')>()),
  prepareRiotSeries: riot.prepareRiotSeries,
  commitRiotSeries: riot.commitRiotSeries,
}))

import {
  applySubmission,
  captainTeamForMatch,
  evaluateSubmission,
  getMatchReportState,
  isMatchConcluded,
  loadReportableMatch,
  matchHasStats,
  parseVetoText,
  type ReportableMatch,
} from './reports'

const { state } = fake
const PAST = '2000-01-01T00:00:00.000Z'
const FUTURE = '2999-01-01T00:00:00.000Z'
const MATCH_ID = 'match-1'
const RIOT_ID = '11111111-2222-3333-4444-555555555555'
const TRACKER = `https://tracker.gg/valorant/match/${RIOT_ID}`

const baseMatch = (over: Partial<Record<string, unknown>> = {}) => ({
  id: MATCH_ID,
  status: 'completed',
  approval_status: 'approved',
  team_a_id: 'team-a',
  team_b_id: 'team-b',
  season_id: 'season-1',
  stage: 'Week 1',
  best_of: 3,
  scheduled_at: PAST,
  team_a_score: 0,
  team_b_score: 0,
  metadata: {},
  ...over,
})

const membership = (profile_id: string, team_id: string, role: string, extra = {}) => ({
  profile_id,
  team_id,
  role,
  is_active: true,
  left_at: null,
  ...extra,
})

function seed() {
  state.tables = {
    matches: [baseMatch(), baseMatch({ id: 'match-draft', approval_status: 'pending' })],
    team_memberships: [
      membership('p-cap-a', 'team-a', 'captain'),
      membership('p-mgr-b', 'team-b', 'manager'),
      membership('p-player-a', 'team-a', 'player'),
      membership('p-cap-x', 'team-x', 'captain'),
      membership('p-left-a', 'team-a', 'captain', { left_at: '2025-06-01T00:00:00.000Z' }),
    ],
    match_reports: [],
    match_maps: [],
    player_match_map_stats: [],
  }
  state.writes = []
  state.fail = {}
  riot.prepareRiotSeries.mockReset()
  riot.commitRiotSeries.mockReset()
  events.notifyMatchResult.mockClear()
}

beforeEach(seed)

const match = (over: Partial<Record<string, unknown>> = {}) => baseMatch(over) as ReportableMatch

/** A PreparedSeries the way prepareRiotSeries shapes one, with two maps won 2-0 to team A. */
function prepared(
  over: { maps?: { teamARounds: number; teamBRounds: number }[]; checks?: unknown[] } = {}
) {
  const maps = over.maps ?? [
    { teamARounds: 13, teamBRounds: 4 },
    { teamARounds: 13, teamBRounds: 9 },
  ]
  return {
    ok: true,
    series: {
      ids: [RIOT_ID],
      teamAId: 'team-a',
      teamBId: 'team-b',
      seriesMaps: [],
      preview: {
        maps: maps.map((m) => ({
          ...m,
          matchId: 'x',
          mapName: 'Ascent',
          startedAt: null,
          score: '',
          playerCount: 10,
          isForfeit: false,
        })),
      },
      autoTeamChecks: over.checks ?? [
        { ok: true, teamIds: ['team-a', 'team-b'] },
        { ok: true, teamIds: ['team-b', 'team-a'] },
      ],
    },
  }
}

type SubmitOpts = Parameters<typeof evaluateSubmission>[0]
type PrepOpts = Parameters<typeof prepared>[0]
type Hold = {
  label: string
  opts?: Partial<SubmitOpts>
  prep?: PrepOpts
  setup?: () => void
  expected: string
}

const submitOpts = (over: Partial<SubmitOpts> = {}) => ({
  match: match(),
  trackerInput: TRACKER,
  region: 'na' as const,
  forfeitMap: null,
  note: null,
  ...over,
})

async function thrown(
  run: () => Promise<unknown>
): Promise<{ status: number; message: string } | null> {
  try {
    await run()
    return null
  } catch (e) {
    const err = e as { status: number; body: { message: string } }
    return { status: err.status, message: err.body.message }
  }
}

describe('loadReportableMatch', () => {
  it('refuses a match that is not approved, as if it does not exist', async () => {
    expect(await thrown(() => loadReportableMatch('match-draft'))).toMatchObject({ status: 404 })
  })

  it('refuses an unknown match', async () => {
    expect(await thrown(() => loadReportableMatch('nope'))).toMatchObject({ status: 404 })
  })

  it('returns an approved match', async () => {
    expect(await loadReportableMatch(MATCH_ID)).toMatchObject({ id: MATCH_ID, team_a_id: 'team-a' })
  })
})

describe('isMatchConcluded', () => {
  it('treats a cancelled match as never concluded, even if its status says completed', () => {
    expect(isMatchConcluded({ status: 'cancelled', scheduled_at: PAST })).toBe(false)
  })

  it('treats a scheduled match in the future as not yet played', () => {
    expect(isMatchConcluded({ status: 'scheduled', scheduled_at: FUTURE })).toBe(false)
  })

  it('treats a scheduled match whose time has passed as concluded, even before anyone flips the status', () => {
    expect(isMatchConcluded({ status: 'scheduled', scheduled_at: PAST })).toBe(true)
  })

  it('treats a live or completed match as concluded', () => {
    expect(isMatchConcluded({ status: 'live', scheduled_at: FUTURE })).toBe(true)
    expect(isMatchConcluded({ status: 'completed', scheduled_at: null })).toBe(true)
  })
})

describe('captainTeamForMatch: only a captain or manager of one of the two teams', () => {
  const both = match()

  it('returns the team a captain runs', async () => {
    expect(await captainTeamForMatch('p-cap-a', both)).toBe('team-a')
  })

  it('treats a manager like a captain', async () => {
    expect(await captainTeamForMatch('p-mgr-b', both)).toBe('team-b')
  })

  it('refuses a plain player on a team in the match', async () => {
    expect(await captainTeamForMatch('p-player-a', both)).toBeNull()
  })

  it('refuses a captain of a team that is not in this match', async () => {
    expect(await captainTeamForMatch('p-cap-x', both)).toBeNull()
  })

  it('ignores a captaincy the player has left', async () => {
    expect(await captainTeamForMatch('p-left-a', both)).toBeNull()
  })

  it('answers null without a lookup when a side of the match is unset', async () => {
    expect(await captainTeamForMatch('p-cap-a', match({ team_b_id: null }))).toBeNull()
  })

  it('fails loudly when the membership lookup errors, rather than treating it as no captaincy', async () => {
    state.fail['team_memberships.select'] = { message: 'boom' }
    expect(await thrown(() => captainTeamForMatch('p-cap-a', both))).toMatchObject({ status: 500 })
  })
})

describe('getMatchReportState: the submission panel only shows to a captain of a played match', () => {
  const played = {
    id: MATCH_ID,
    status: 'completed',
    scheduled_at: PAST,
    team_a_id: 'team-a',
    team_b_id: 'team-b',
  }

  it('shows nothing to a signed-out viewer', async () => {
    expect(await getMatchReportState(null, played)).toBeNull()
  })

  it('shows nothing to a signed-in player who is not a captain', async () => {
    expect(await getMatchReportState('p-player-a', played)).toBeNull()
  })

  it('shows nothing before the match is played', async () => {
    expect(
      await getMatchReportState('p-cap-a', { ...played, status: 'scheduled', scheduled_at: FUTURE })
    ).toBeNull()
  })

  it('gives a captain their team and no latest report yet', async () => {
    expect(await getMatchReportState('p-cap-a', played)).toEqual({
      captainTeamId: 'team-a',
      latest: null,
    })
  })

  it('marks the latest report as the other team’s when it was not sent by the viewer’s team', async () => {
    state.tables.match_reports = [
      {
        id: 'r-1',
        match_id: MATCH_ID,
        status: 'pending',
        team_id: 'team-b',
        review_reasons: ['x'],
        created_at: '2026-01-01',
      },
    ]
    const report = await getMatchReportState('p-cap-a', played)
    expect(report?.latest).toMatchObject({
      id: 'r-1',
      status: 'pending',
      byOwnTeam: false,
      reviewReasons: ['x'],
    })
  })
})

describe('evaluateSubmission: input is checked before any Riot fetch', () => {
  it('refuses a match whose teams are not both set', async () => {
    expect(
      await thrown(() => evaluateSubmission(submitOpts({ match: match({ team_b_id: null }) })))
    ).toMatchObject({ status: 400 })
    expect(riot.prepareRiotSeries).not.toHaveBeenCalled()
  })

  it('refuses input with no tracker link or match id, without fetching', async () => {
    expect(
      await thrown(() => evaluateSubmission(submitOpts({ trackerInput: 'not a link' })))
    ).toMatchObject({ status: 400 })
    expect(riot.prepareRiotSeries).not.toHaveBeenCalled()
  })

  it('refuses a series Riot cannot prepare for this match', async () => {
    riot.prepareRiotSeries.mockResolvedValue({
      ok: false,
      needsManualTeams: true,
      reason: 'No rosters.',
      unmatchedPlayers: [],
    })
    expect(await thrown(() => evaluateSubmission(submitOpts()))).toMatchObject({
      status: 422,
      message: 'No rosters.',
    })
  })
})

describe('evaluateSubmission: a clean submission imports itself, anything else goes to review', () => {
  it('returns no review reasons for a clean two-map sweep', async () => {
    riot.prepareRiotSeries.mockResolvedValue(prepared())
    const out = await evaluateSubmission(submitOpts())
    expect(out.reviewReasons).toEqual([])
  })

  it.each<Hold>([
    {
      label: 'a forfeited map',
      opts: {
        forfeitMap: {
          order: 1,
          winnerTeamId: 'team-a',
          winnerRounds: 13,
          loserRounds: 0,
          label: null,
        },
      },
      expected: 'Includes a forfeited map.',
    },
    {
      label: 'a note for admins',
      opts: { note: 'Ask me about the lag' },
      expected: 'The captain left a note for admins.',
    },
    {
      label: 'a match that already has stats',
      setup: () => {
        state.tables.player_match_map_stats = [{ match_id: MATCH_ID, match_map_id: 'mm-1' }]
      },
      expected: 'already has stats',
    },
    {
      label: 'a match with no stage',
      opts: { match: match({ stage: null }) },
      expected: 'no stage set',
    },
    {
      label: 'a map already imported on another match',
      setup: () => {
        state.tables.match_maps = [
          { match_id: 'other', source_filename: `riot-${RIOT_ID}-map-1.json` },
        ]
      },
      expected: 'already imported on a different match',
    },
    {
      label: 'a lobby that reads as the other team',
      prep: { checks: [{ ok: true, teamIds: ['team-a', 'team-x'] }] },
      expected: 'looks like a different team',
    },
    {
      label: 'a lobby the rosters could not confirm',
      prep: { checks: [{ ok: false, reason: 'no roster', unmatched: [] }] },
      expected: "couldn't confirm the teams",
    },
    {
      label: 'maps that do not finish a best-of-3',
      prep: { maps: [{ teamARounds: 13, teamBRounds: 4 }] },
      expected: "doesn't finish a best-of-3",
    },
    {
      label: 'a recorded score the maps contradict',
      opts: { match: match({ status: 'completed', team_a_score: 1, team_b_score: 2 }) },
      expected: 'recorded as 1-2',
    },
  ])('holds $label for an admin', async ({ opts, prep, setup, expected }) => {
    setup?.()
    riot.prepareRiotSeries.mockResolvedValue(prepared(prep))
    const out = await evaluateSubmission(submitOpts(opts))
    expect(out.reviewReasons.join(' | ')).toContain(expected)
  })

  it('reads the held reason itself, not just that there is one', async () => {
    riot.prepareRiotSeries.mockResolvedValue(prepared())
    const out = await evaluateSubmission(submitOpts({ note: 'lag' }))
    expect(out.reviewReasons).toEqual(['The captain left a note for admins.'])
  })
})

describe('applySubmission: an approved import lands on its own match', () => {
  it('refuses to import onto a match with no stage, writing nothing', async () => {
    expect(
      await thrown(() => applySubmission(match({ stage: null }), {} as never, 'p-admin'))
    ).toMatchObject({ status: 400 })
    expect(riot.commitRiotSeries).not.toHaveBeenCalled()
    expect(events.notifyMatchResult).not.toHaveBeenCalled()
  })

  it('commits the series to this match as the importer and announces the result', async () => {
    const series = { marker: 'series' } as never
    riot.commitRiotSeries.mockResolvedValue({ matchId: MATCH_ID, teamAScore: 2, teamBScore: 0 })
    const result = await applySubmission(match(), series, 'p-cap-a')
    expect(result).toEqual({ matchId: MATCH_ID, teamAScore: 2, teamBScore: 0 })
    expect(riot.commitRiotSeries).toHaveBeenCalledWith(
      series,
      expect.objectContaining({
        stage: 'Week 1',
        targetMatchId: MATCH_ID,
        importerProfileId: 'p-cap-a',
      })
    )
    expect(events.notifyMatchResult).toHaveBeenCalledWith(MATCH_ID, 'p-cap-a')
  })
})

describe('parseVetoText', () => {
  it('gives no lines for a missing or blank value', () => {
    expect(parseVetoText(undefined)).toEqual([])
    expect(parseVetoText(42)).toEqual([])
    expect(parseVetoText('   \n  ')).toEqual([])
  })

  it('splits pasted text into trimmed lines, dropping blanks', () => {
    expect(parseVetoText('  ban A  \r\n\r\npick B\n')).toEqual(['ban A', 'pick B'])
  })
})

describe('matchHasStats', () => {
  it('is true once a match has player stats, false before', async () => {
    expect(await matchHasStats(MATCH_ID)).toBe(false)
    state.tables.player_match_map_stats = [{ match_id: MATCH_ID }]
    expect(await matchHasStats(MATCH_ID)).toBe(true)
  })
})
