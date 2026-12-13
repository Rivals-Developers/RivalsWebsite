import { describe, expect, it, vi } from 'vitest'
import {
  runBulkImport,
  type BulkImportDeps,
  type BulkSignupRow,
  type SignupPatch,
} from './bulk-import'

/** Top performer +2 SD, bottom −2 SD at rank score 13; no-stats line 7 + 0.6·r. */
const SCALE = { topPerf: 2, bottomPerf: -2, bottomRankScore: 13, noStats: { a: 7, b: 0.6 } }

function row(overrides: Partial<BulkSignupRow> = {}): BulkSignupRow {
  return {
    id: 's1',
    display_name: 'ginzburg',
    riot_tag: 'na1',
    current_rank: null,
    peak_rank: null,
    computed_value: null,
    puuid: null,
    performance: null,
    scale: SCALE,
    v26_comp_games: 150,
    accounts: [{ riotId: 'ginzburg#na1', puuid: 'p1' }],
    alts: [],
    alt_check: null,
    ...overrides,
  }
}

/** Half a standard deviation above the league. */
const PERF = { perf: 0.5, rankThen: 'Gold 1' }

const ALT = { riotId: 'alt#NA1', puuid: 'p-alt' }
const CHECKED = {
  riotId: 'ginzburg#na1',
  currentRank: null,
  peakRank: null,
  games: 0,
  baseScore: null,
}
const ALT_CHECK = { main: CHECKED, alts: [], usedRiotId: CHECKED.riotId, higherAlt: 'alt#NA1' }

function deps(overrides: Partial<BulkImportDeps> = {}) {
  const saved: Array<{ id: string; patch: SignupPatch }> = []
  const base: BulkImportDeps = {
    lookupRiot: vi.fn(async () => ({
      currentRank: 'Gold 1',
      peakRank: 'Platinum 3',
    })),
    checkGames: vi.fn(async () => ({ games: 40, account: 'ginzburg#na1' })),
    save: vi.fn(async (id: string, patch: SignupPatch) => {
      saved.push({ id, patch })
    }),
    now: () => 0,
    ...overrides,
  }
  return { deps: base, saved }
}

describe('runBulkImport', () => {
  const filled = { current_rank: 'Gold 1', peak_rank: 'Platinum 3', computed_value: 13.25 }

  it('leaves a scored row alone once ratings are locked', async () => {
    const { deps: d, saved } = deps()
    const report = await runBulkImport(
      [row({ ...filled, current_rank: null, locked: true }), row({ id: 's2', locked: true })],
      d
    )
    expect(report.rows[0]).toEqual(expect.objectContaining({ id: 's1', outcome: 'skipped' }))
    expect(saved.map((s) => s.id)).toEqual(['s2'])
  })

  it('reports each row as it starts and finishes', async () => {
    const { deps: d } = deps()
    const events: unknown[] = []
    await runBulkImport([row(), row({ id: 's2', display_name: null, riot_tag: null })], d, {
      onProgress: (event) => events.push(event),
    })
    expect(events).toEqual([
      { type: 'start', index: 0, name: 'ginzburg#na1' },
      { type: 'row', index: 0, row: expect.objectContaining({ id: 's1', outcome: 'updated' }) },
      { type: 'start', index: 1, name: 'Unknown' },
      { type: 'row', index: 1, row: expect.objectContaining({ id: 's2', outcome: 'skipped' }) },
    ])
  })

  it('counts games for a filled row that has not been checked', async () => {
    const { deps: d } = deps()
    const report = await runBulkImport([row({ ...filled, v26_comp_games: null })], d)

    expect(d.checkGames).toHaveBeenCalledTimes(1)
    expect(d.lookupRiot).not.toHaveBeenCalled()
    expect(report.updated).toBe(1)
    expect(report.rows[0].detail).toContain('V26 games: 40.')
  })

  it('counts a player under the minimum again, but not one who reached it', async () => {
    const { deps: d } = deps()
    await runBulkImport([row({ ...filled, v26_comp_games: 99 })], d)
    await runBulkImport([row({ ...filled, v26_comp_games: 100 })], d, { overwrite: true })

    expect(d.checkGames).toHaveBeenCalledTimes(1)
  })

  it('leaves the row for the next call when the games check is rate limited', async () => {
    const limited = Object.assign(new Error('slow down'), { status: 429, retryAfterMs: 5000 })
    const { deps: d } = deps({
      checkGames: vi.fn(async () => {
        throw limited
      }),
    })
    const report = await runBulkImport([row({ v26_comp_games: null })], d)

    expect(report.processed).toBe(0)
    expect(report.stoppedEarly).toBe(true)
    expect(report.retryAfterMs).toBe(5000)
    expect(d.lookupRiot).not.toHaveBeenCalled()
  })

  it('still fills ranks when the games check fails', async () => {
    const { deps: d, saved } = deps({
      checkGames: vi.fn(async () => {
        throw new Error('down')
      }),
    })
    const report = await runBulkImport([row({ v26_comp_games: null })], d)

    expect(saved).toHaveLength(1)
    expect(report.rows[0].detail).toContain('V26 games: down')
  })

  it('fills blank ranks and recomputes the value', async () => {
    const { deps: d, saved } = deps()
    const report = await runBulkImport([row()], d)

    expect(report.updated).toBe(1)
    expect(saved).toHaveLength(1)
    expect(saved[0].patch).toMatchObject({ current_rank: 'Gold 1', peak_rank: 'Platinum 3' })
    expect(saved[0].patch.computed_value).toBeGreaterThan(0)
  })

  it('blends the performance score into the recomputed value', async () => {
    const { deps: d, saved } = deps()
    await runBulkImport([row({ id: 'a' })], d)
    await runBulkImport([row({ id: 'b', performance: PERF })], d)

    // Gold 1 (10) and Platinum 3 (15): 0.35·10 + 0.65·15 = 13.25. Without stats
    // the rank average (7 + 0.6 × 13.25) is above that, so the score stays 13.25.
    // With +0.5 SD the performance score is 13 + 2.5/4 × 12 = 20.5:
    // 0.75 × 13.25 + 0.25 × 20.5 = 15.06.
    expect(saved[0].patch.computed_value).toBe(13.25)
    expect(saved[1].patch.computed_value).toBe(15.06)
  })

  it('checks alts on a filled row without changing its ranks', async () => {
    const { deps: d, saved } = deps({
      lookupRiot: vi.fn(async () => ({
        currentRank: 'Diamond 1',
        peakRank: 'Diamond 1',
        altCheck: ALT_CHECK,
      })),
    })
    const report = await runBulkImport(
      [
        row({
          current_rank: 'Gold 1',
          peak_rank: 'Platinum 3',
          computed_value: 13.25,
          alts: [ALT],
        }),
      ],
      d
    )

    expect(report.updated).toBe(1)
    expect(report.rows[0].detail).toContain('Alt higher: alt#NA1')
    expect(saved[0].patch).toMatchObject({
      current_rank: 'Gold 1',
      peak_rank: 'Platinum 3',
      alt_check: ALT_CHECK,
    })
  })

  it('does not check alts twice', async () => {
    const { deps: d } = deps()
    await runBulkImport(
      [
        row({
          current_rank: 'Gold 1',
          peak_rank: 'Platinum 3',
          computed_value: 13.25,
          alts: [ALT],
          alt_check: ALT_CHECK,
        }),
      ],
      d
    )

    expect(d.lookupRiot).not.toHaveBeenCalled()
  })

  it('skips rows that already have both ranks', async () => {
    const { deps: d, saved } = deps()
    const report = await runBulkImport(
      [row({ current_rank: 'Gold 1', peak_rank: 'Platinum 3', computed_value: 13.25 })],
      d
    )

    expect(report.skipped).toBe(1)
    expect(saved).toHaveLength(0)
    expect(d.lookupRiot).not.toHaveBeenCalled()
  })

  it('refreshes the score of a filled row when its performance has changed', async () => {
    const { deps: d, saved } = deps()
    const report = await runBulkImport(
      [
        row({
          current_rank: 'Gold 1',
          peak_rank: 'Platinum 3',
          computed_value: 13.25,
          performance: PERF,
        }),
      ],
      d
    )

    expect(report.updated).toBe(1)
    expect(saved[0].patch).toEqual({
      current_rank: 'Gold 1',
      peak_rank: 'Platinum 3',
      computed_value: 15.06,
    })
    expect(d.lookupRiot).not.toHaveBeenCalled()
  })

  it('refreshes the score when a lookup has no new ranks to add', async () => {
    const { deps: d, saved } = deps({ lookupRiot: vi.fn(async () => null) })
    await runBulkImport(
      [
        row({
          current_rank: 'Gold 1',
          peak_rank: 'Platinum 3',
          computed_value: 13.25,
          performance: PERF,
        }),
      ],
      d,
      { overwrite: true }
    )

    expect(saved[0].patch.computed_value).toBe(15.06)
  })

  it('does not overwrite an existing value unless asked to', async () => {
    const { deps: d, saved } = deps()
    await runBulkImport([row({ current_rank: 'Silver 2' })], d, {})

    expect(saved[0].patch.current_rank).toBe('Silver 2')
    expect(saved[0].patch.peak_rank).toBe('Platinum 3')
  })

  it('replaces existing values when overwrite is set', async () => {
    const { deps: d, saved } = deps()
    await runBulkImport([row({ current_rank: 'Silver 2' })], d, { overwrite: true })

    expect(saved[0].patch.current_rank).toBe('Gold 1')
  })

  it('keeps a manually adjusted row on overwrite with skipManual, filling only blanks', async () => {
    const { deps: d, saved } = deps()
    await runBulkImport(
      [
        row({ id: 'manual', current_rank: 'Silver 2', manual: true }),
        row({ id: 'auto', current_rank: 'Silver 2' }),
      ],
      d,
      { overwrite: true, skipManual: true }
    )

    const manual = saved.find((s) => s.id === 'manual')!
    const auto = saved.find((s) => s.id === 'auto')!
    expect(manual.patch.current_rank).toBe('Silver 2')
    expect(manual.patch.peak_rank).toBe('Platinum 3')
    expect(auto.patch.current_rank).toBe('Gold 1')
  })

  it('looks up by the linked PUUID, even without a tagline', async () => {
    const { deps: d, saved } = deps()
    await runBulkImport([row({ riot_tag: null, puuid: 'puuid-1' })], d)

    expect(d.lookupRiot).toHaveBeenCalledWith(
      { riotId: null, puuid: 'puuid-1', alts: [] },
      expect.anything()
    )
    expect(saved).toHaveLength(1)
  })

  it('never touches rows without a linked account or tagline', async () => {
    const { deps: d, saved } = deps()
    const report = await runBulkImport([row({ riot_tag: null })], d, {})

    expect(report.skipped).toBe(1)
    expect(saved).toHaveLength(0)
    expect(d.lookupRiot).not.toHaveBeenCalled()
  })

  it('records a failure for one row without sinking the rest', async () => {
    const lookupRiot = vi
      .fn()
      .mockRejectedValueOnce(new Error('Riot lookup is rate limited right now.'))
      .mockResolvedValue({ currentRank: 'Gold 1', peakRank: 'Gold 3' })

    const { deps: d, saved } = deps({ lookupRiot })
    const report = await runBulkImport([row({ id: 'a' }), row({ id: 'b' })], d, {})

    expect(report.failed).toBe(1)
    expect(report.updated).toBe(1)
    expect(report.rows[0]).toMatchObject({ id: 'a', outcome: 'failed' })
    expect(report.rows[0].detail).toContain('rate limited')
    expect(saved.map((s) => s.id)).toEqual(['b'])
  })

  it('passes the end of its time budget to the lookup as a deadline', async () => {
    const { deps: d } = deps({ now: () => 5000 })
    await runBulkImport([row()], d, { timeBudgetMs: 3000 })
    expect(d.lookupRiot).toHaveBeenCalledWith(expect.anything(), { deadline: 8000 })
  })

  it('pauses on a rate limit, leaving the row for the next call', async () => {
    const limited = Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 12_000 })
    const lookupRiot = vi
      .fn()
      .mockResolvedValueOnce({ currentRank: 'Gold 1', peakRank: 'Gold 3' })
      .mockRejectedValueOnce(limited)

    const { deps: d, saved } = deps({ lookupRiot })
    const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })]
    const report = await runBulkImport(rows, d, {})

    expect(report.failed).toBe(0)
    expect(report.processed).toBe(1)
    expect(report.stoppedEarly).toBe(true)
    expect(report.remaining).toBe(2)
    expect(report.retryAfterMs).toBe(12_000)
    expect(saved.map((s) => s.id)).toEqual(['a'])
    expect(lookupRiot).toHaveBeenCalledTimes(2)
  })

  it('stops on the time budget and reports what is left', async () => {
    let clock = 0
    const { deps: d, saved } = deps({ now: () => clock })
    // Each lookup burns a second of the budget.
    d.lookupRiot = vi.fn(async () => {
      clock += 1000
      return { currentRank: 'Gold 1', peakRank: 'Gold 3' }
    })

    const rows = Array.from({ length: 10 }, (_, i) => row({ id: `s${i}` }))
    const report = await runBulkImport(rows, d, { timeBudgetMs: 3000 })

    expect(report.stoppedEarly).toBe(true)
    expect(report.processed).toBe(3)
    expect(report.remaining).toBe(7)
    expect(saved).toHaveLength(3)
  })

  it('reports no rank on record as a skip rather than a failure', async () => {
    const { deps: d, saved } = deps({ lookupRiot: vi.fn(async () => null) })
    const report = await runBulkImport([row()], d, {})

    expect(report.skipped).toBe(1)
    expect(report.failed).toBe(0)
    expect(saved).toHaveLength(0)
    expect(report.rows[0].detail).toContain('no competitive rank since V26 Act 1')
  })
})
