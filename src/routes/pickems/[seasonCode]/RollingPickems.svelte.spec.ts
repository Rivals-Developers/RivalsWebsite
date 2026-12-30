import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-svelte'

import type { RollingSlot } from '#lib/rolling-pickems.ts'
import RollingPickems from './RollingPickems.svelte'
import { RollingPicks } from './rolling-picks.svelte.ts'

const slot = (key: string, a: string, b: string, over: Partial<RollingSlot> = {}): RollingSlot => ({
  key,
  kind: 'assigned',
  groupKey: 'Group A vs Group B',
  teamAId: a,
  teamBId: b,
  matchId: null,
  scheduledAt: null,
  startAt: null,
  state: 'open',
  winnerId: null,
  counts: true,
  week: null,
  ...over,
})
const teams = ['Alpha', 'Bravo', 'Comet', 'Delta'].map((name) => ({ id: name, name, tag: null }))

function show(slots: RollingSlot[], myTeamIds: string[] = []) {
  return render(RollingPickems, {
    display: {
      event: { id: 'e1', title: 'Regular season', status: 'open' },
      slots,
      teams,
      boards: {
        total: [{ rank: 1, score: 1, decided: 1, user: { id: 'p2', name: 'Birch' } }],
        weeks: [],
      },
      preview: false,
      myPicks: { picks: {}, pickedAt: {} },
      myTeamIds,
      viewer: { isLoggedIn: true, canEdit: true },
      now: Date.now(),
    },
    season: { id: 's1', code: 's5', name: 'Season 5' },
    heading: 'Regular season',
    me: { id: 'p1' },
    picks: new RollingPicks('s1', { picks: {}, pickedAt: {} }),
  } as never)
}

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

it('saves each pick on its own, and clears it on a second tap', async () => {
  fetchMock.mockImplementation(async () => Response.json({ picks: {}, pickedAt: {} }))
  await show([slot('ab', 'Alpha', 'Bravo'), slot('cd', 'Comet', 'Delta')])
  const alpha = page.getByRole('button', { name: 'Alpha' })
  await alpha.click()
  await expect.element(alpha).toHaveAttribute('aria-pressed', 'true')
  await alpha.click()
  await expect.element(alpha).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => fetchMock.mock.calls.length).toBe(2)
  expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
    { slotKey: 'ab', teamId: 'Alpha' },
    { slotKey: 'ab', teamId: null },
  ])
})

it('puts the pick back and says why when it was not saved', async () => {
  fetchMock.mockResolvedValue(Response.json({ message: 'That match has started' }, { status: 400 }))
  await show([slot('ab', 'Alpha', 'Bravo')])
  const alpha = page.getByRole('button', { name: 'Alpha' })
  await alpha.click()
  await expect.element(page.getByText('That match has started')).toBeVisible()
  await expect.element(alpha).toHaveAttribute('aria-pressed', 'false')
})

it('moves a match out of the open list once its start has passed', async () => {
  const startAt = new Date(Date.now() - 1000).toISOString()
  await show([slot('ab', 'Alpha', 'Bravo', { startAt }), slot('cd', 'Comet', 'Delta')])
  await expect.element(page.getByRole('button', { name: 'Comet' })).toBeEnabled()
  await expect.element(page.getByRole('button', { name: 'Alpha' })).not.toBeInTheDocument()
  await page.getByRole('button', { name: 'Started' }).click()
  await expect.element(page.getByRole('button', { name: 'Alpha' })).toBeDisabled()
})

it('does not offer the team playing against yours', async () => {
  await show([slot('ab', 'Alpha', 'Bravo')], ['Alpha'])
  await expect.element(page.getByRole('button', { name: 'Alpha' })).toBeEnabled()
  await expect.element(page.getByRole('button', { name: 'Bravo' })).toBeDisabled()
})

it('shows someone else’s picks on started matches only', async () => {
  const played = slot('ab', 'Alpha', 'Bravo', {
    state: 'final',
    winnerId: 'Alpha',
    startAt: '2026-01-02T00:00:00Z',
    week: 1,
  })
  fetchMock.mockResolvedValue(
    Response.json({ picks: { ab: 'Alpha' }, pickedAt: { ab: '2026-01-01T00:00:00Z' } })
  )
  await show([played, slot('cd', 'Comet', 'Delta')])
  await page.getByRole('button', { name: 'Birch' }).click()
  expect(fetchMock.mock.calls[0]![0]).toBe('/api/pickems/s1/picks/p2')
  await expect
    .element(page.getByRole('button', { name: 'Alpha' }))
    .toHaveAttribute('aria-pressed', 'true')
  await expect.element(page.getByRole('button', { name: 'Comet' })).not.toBeInTheDocument()
})

it('leaves stage matches to their brackets until they start', async () => {
  const stage = { kind: 'stage', groupKey: 'lcq', matchId: 'm1' } as const
  await show([
    slot('ab', 'Alpha', 'Bravo', stage),
    slot('cd', 'Comet', 'Delta', {
      ...stage,
      state: 'final',
      winnerId: 'Comet',
      startAt: '2026-01-02T00:00:00Z',
    }),
  ])
  await expect.element(page.getByText('LCQ')).toBeVisible()
  await expect.element(page.getByRole('button', { name: 'Comet' })).toBeDisabled()
  await expect.element(page.getByRole('button', { name: 'Alpha' })).not.toBeInTheDocument()
})
