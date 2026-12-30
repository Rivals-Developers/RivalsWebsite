import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-svelte'

import type { RollingSlot } from '#lib/rolling-pickems.ts'
import { buildStageBrackets, type StageMatchInput } from '#lib/seasons/stage-brackets.ts'
import StageDisplay from './StageDisplay.svelte'
import { RollingPicks } from './rolling-picks.svelte.ts'

const match: StageMatchInput = {
  id: 'm1',
  designation: '1-4 Swiss R1',
  status: 'scheduled',
  teamAId: 'a',
  teamBId: 'b',
  scoreA: null,
  scoreB: null,
  winnerId: null,
  at: null,
  forfeit: false,
  roundsA: null,
  roundsB: null,
}
const slot: RollingSlot = {
  key: 'm_m1',
  kind: 'stage',
  groupKey: 'swiss-1-4',
  teamAId: 'a',
  teamBId: 'b',
  matchId: 'm1',
  scheduledAt: null,
  startAt: null,
  state: 'open',
  winnerId: null,
  counts: true,
  week: null,
}
const team = (id: string, name: string) => ({ id, name, tag: null, logo_url: null })

function show(
  over: Partial<RollingSlot> = {},
  {
    myTeamIds = [] as string[],
    loggedIn = true,
    decided = {} as Partial<StageMatchInput>,
    mine = {},
  } = {}
) {
  return render(StageDisplay, {
    stage: buildStageBrackets([{ ...match, ...decided }], { teamCount: 24 })[0],
    brackets: [],
    teams: { a: team('a', 'Alpha'), b: team('b', 'Bravo') },
    season: { id: 's1', code: 's5', name: 'Season 5' },
    heading: "Pick'em",
    rolling: {
      event: { id: 'e1', title: '', status: 'open' },
      slots: [{ ...slot, ...over }],
      preview: false,
      myTeamIds,
      viewer: { isLoggedIn: loggedIn, canEdit: loggedIn },
      now: Date.now(),
    },
    picks: new RollingPicks('s1', { picks: {}, pickedAt: {}, ...mine }),
  } as never)
}
afterEach(() => vi.unstubAllGlobals())

const alpha = () => page.getByRole('button', { name: 'Pick Alpha' })
const bravo = () => page.getByRole('button', { name: 'Pick Bravo' })

it('saves a pick made on the bracket under the match’s own slot', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ picks: {}, pickedAt: {} }))
  vi.stubGlobal('fetch', fetchMock)
  await show()
  await alpha().click()
  await expect.element(alpha()).toHaveAttribute('aria-pressed', 'true')
  await expect.element(page.getByText('Saved')).toBeVisible()
  await expect.element(page.getByText('1 of 1 open picked')).toBeVisible()
  expect(fetchMock.mock.calls[0]![0]).toBe('/api/pickems/s1/picks')
  expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({
    slotKey: 'm_m1',
    teamId: 'a',
  })
})

it('takes no picks once the match has started, or from a guest', async () => {
  const started = await show({ startAt: new Date(Date.now() - 1000).toISOString() })
  await expect.element(page.getByText('Alpha').first()).toBeVisible()
  await expect.element(alpha()).not.toBeInTheDocument()
  await started.unmount()
  await show({}, { loggedIn: false })
  await expect.element(page.getByRole('link', { name: 'Log in to make picks' })).toBeVisible()
  await expect.element(alpha()).not.toBeInTheDocument()
})

it('does not offer the team playing against yours', async () => {
  await show({}, { myTeamIds: ['a'] })
  await expect.element(alpha()).toBeEnabled()
  await expect.element(bravo()).toBeDisabled()
})

it('does not mark a late pick as right', async () => {
  const startAt = '2026-01-02T00:00:00Z'
  await show(
    { state: 'final', winnerId: 'a', startAt },
    {
      decided: { status: 'completed', winnerId: 'a', scoreA: 2, scoreB: 0, at: startAt },
      mine: { picks: { m_m1: 'a' }, pickedAt: { m_m1: '2026-01-02T01:00:00Z' } },
    }
  )
  await expect.element(page.getByText('Picked late')).toBeVisible()
  await expect.element(page.getByLabelText('Your pick')).toBeVisible()
  await expect.element(page.getByLabelText('Pick won')).not.toBeInTheDocument()
})

it('fills the Grudge Match from the Swiss and LCQ picks, and takes a pick on it', async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ picks: {}, pickedAt: {} }))
  vi.stubGlobal('fetch', fetchMock)
  const r1 = { status: 'completed', designation: '5-8 Swiss R1' }
  const brackets = buildStageBrackets(
    [
      { ...match, ...r1, id: 'r1', teamAId: 'c', teamBId: 'a', winnerId: 'c' },
      { ...match, ...r1, id: 'r2', teamAId: 'd', teamBId: 'b', winnerId: 'd' },
      { ...match, id: 'low', designation: '5-8 Swiss R2' },
      { ...match, id: 'final', designation: 'LCQ Final', teamAId: 'x', teamBId: 'y' },
    ],
    { teamCount: 24, all: true }
  )
  const picks = new RollingPicks('s1', { picks: { m_low: 'b' }, pickedAt: {} })
  await render(StageDisplay, {
    stage: brackets.find((b) => b.key === 'grudge'),
    brackets,
    teams: { a: team('a', 'Alpha'), b: team('b', 'Bravo'), x: team('x', 'Xray') },
    season: { id: 's1', code: 's5', name: 'Season 5' },
    heading: "Pick'em",
    rolling: {
      event: { id: 'e1', title: '', status: 'open' },
      slots: [],
      preview: false,
      myTeamIds: [],
      viewer: { isLoggedIn: true, canEdit: true },
      now: Date.now(),
    },
    picks,
  } as never)
  // Picking Bravo to win the 0-1 match sends Alpha here; nobody is picked from the LCQ yet.
  await expect.element(page.getByText('Pick the LCQ final to fill in this match.')).toBeVisible()
  await expect.element(page.getByText('Alpha')).toBeVisible()
  await expect.element(alpha()).not.toBeInTheDocument()

  picks.choose('m_final', 'x')
  await page.getByRole('button', { name: 'Pick Xray' }).click()
  await expect.element(page.getByText('1 of 1 open picked')).toBeVisible()
  await expect.poll(() => fetchMock.mock.calls.length).toBe(2)
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toEqual({
    slotKey: 'grudge',
    teamId: 'x',
  })

  // Another LCQ winner takes the place, and the pick on the old one no longer shows.
  picks.choose('m_final', 'y')
  await expect.element(page.getByText('0 of 1 open picked')).toBeVisible()
})
