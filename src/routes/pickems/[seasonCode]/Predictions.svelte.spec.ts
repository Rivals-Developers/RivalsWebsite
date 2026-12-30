import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { render } from 'vitest-browser-svelte'

import type { Prediction } from '#lib/predictions.ts'
import type { RollingSlot } from '#lib/rolling-pickems.ts'
import { PredictionBook } from './prediction-book.svelte.ts'
import Predictions from './Predictions.svelte'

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
const placed = (slotKey: string, teamId: string, points: number): Prediction => ({
  slotKey,
  teamId,
  points,
  placedAt: '2026-01-01T00:00:00Z',
})

function show(
  slots: RollingSlot[],
  { mine = [], myTeamIds = [] }: { mine?: Prediction[]; myTeamIds?: string[] } = {}
) {
  const pools = { ab: { a: 700, b: 100, players: 4 } }
  return render(Predictions, {
    display: {
      event: { id: 'e1', title: 'Regular season', status: 'open' },
      slots,
      teams,
      pools,
      given: 1000,
      boards: {
        total: [{ rank: 1, points: 1250, won: 1, decided: 1, user: { id: 'p2', name: 'Birch' } }],
        weeks: [],
      },
      preview: false,
      myPredictions: mine,
      myTeamIds,
      viewer: { isLoggedIn: true, canEdit: true },
      now: Date.now(),
    },
    season: { id: 's1', code: 's5', name: 'Season 5' },
    heading: 'Predictions',
    me: { id: 'p1' },
    book: new PredictionBook('s1', mine, pools),
  } as never)
}

const team = (name: string) => page.getByRole('button', { name: new RegExp(`^${name}`) })

const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

it('shows what each side pays, and saves points on a team', async () => {
  await show([slot('ab', 'Alpha', 'Bravo'), slot('cd', 'Comet', 'Delta')])
  await expect.element(team('Alpha')).toMatchTextContent(/1\.25x/)
  await expect.element(team('Bravo')).toMatchTextContent(/5\.00x/)
  await expect.element(team('Comet')).toMatchTextContent(/2\.00x/)

  await team('Bravo').click()
  await page.getByLabelText('Points on Bravo').fill('100')
  // Its own points count: 1,100 in the pool with the house's, 300 of them on Bravo.
  await expect.element(page.getByText('Pays 367')).toBeVisible()
  fetchMock.mockResolvedValue(
    Response.json({
      prediction: placed('ab', 'Bravo', 100),
      pool: { a: 700, b: 200, players: 5 },
    })
  )
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.element(team('Bravo')).toMatchTextContent(/3\.67x/)
  await expect.element(team('Bravo')).toHaveAttribute('aria-pressed', 'true')
  await expect.element(page.getByText('900', { exact: true })).toBeVisible()
  const [url, init] = fetchMock.mock.calls[0]!
  expect(url).toBe('/api/pickems/s1/predictions')
  expect(JSON.parse(String(init!.body))).toEqual({ slotKey: 'ab', teamId: 'Bravo', points: 100 })
})

it('will not save more points than are left, counting those already on the match', async () => {
  const mine = [placed('ab', 'Alpha', 300), placed('cd', 'Comet', 600)]
  await show([slot('ab', 'Alpha', 'Bravo'), slot('cd', 'Comet', 'Delta')], { mine })
  await team('Alpha').click()
  const save = page.getByRole('button', { name: 'Save' })
  await page.getByRole('button', { name: 'All 400' }).click()
  await expect.element(save).toBeEnabled()
  await page.getByLabelText('Points on Alpha').fill('401')
  await expect.element(save).toBeDisabled()
  await expect.element(page.getByText('You have 400 points to use.')).toBeVisible()
})

it('takes points back, and says why when something was not saved', async () => {
  await show([slot('ab', 'Alpha', 'Bravo')], { mine: [placed('ab', 'Alpha', 300)] })
  await team('Alpha').click()
  fetchMock.mockResolvedValueOnce(
    Response.json({ message: 'That match has started' }, { status: 400 })
  )
  await page.getByRole('button', { name: 'Take back' }).click()
  await expect.element(page.getByText('That match has started')).toBeVisible()
  await expect.element(team('Alpha')).toMatchTextContent(/300 pts/)

  fetchMock.mockResolvedValueOnce(
    Response.json({ prediction: null, pool: { a: 400, b: 100, players: 3 } })
  )
  await page.getByRole('button', { name: 'Take back' }).click()
  await expect.element(team('Alpha')).not.toMatchTextContent(/300 pts/)
  expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body))).toMatchObject({ teamId: null })
})

it('moves a match out of the open list once its start has passed', async () => {
  const startAt = new Date(Date.now() - 1000).toISOString()
  await show([slot('ab', 'Alpha', 'Bravo', { startAt }), slot('cd', 'Comet', 'Delta')])
  await expect.element(team('Comet')).toBeEnabled()
  await expect.element(team('Alpha')).not.toBeInTheDocument()
  await page.getByRole('button', { name: 'Started' }).click()
  await expect.element(team('Alpha')).toBeDisabled()
})

it('does not offer the team playing against yours, or a match added too late', async () => {
  await show(
    [
      slot('ab', 'Alpha', 'Bravo'),
      slot('cd', 'Comet', 'Delta', { kind: 'free', groupKey: '', counts: false }),
    ],
    { myTeamIds: ['Alpha'] }
  )
  await expect.element(team('Alpha')).toBeEnabled()
  await expect.element(team('Bravo')).toBeDisabled()
  await expect.element(team('Comet')).toBeDisabled()
})

it('shows someone else’s predictions on started matches, with what they won', async () => {
  const played = slot('ab', 'Alpha', 'Bravo', {
    state: 'final',
    winnerId: 'Alpha',
    startAt: '2026-01-02T00:00:00Z',
    week: 1,
  })
  fetchMock.mockResolvedValue(Response.json([placed('ab', 'Alpha', 400)]))
  await show([played, slot('cd', 'Comet', 'Delta')])
  await page.getByRole('button', { name: 'Birch' }).click()
  expect(fetchMock.mock.calls[0]![0]).toBe('/api/pickems/s1/predictions/p2')
  await expect.element(team('Alpha')).toHaveAttribute('aria-pressed', 'true')
  await expect.element(page.getByText('+100')).toBeVisible()
  await expect.element(team('Comet')).not.toBeInTheDocument()
})

it('leaves stage matches to their brackets', async () => {
  const stage = { kind: 'stage', groupKey: 'lcq', matchId: 'm1' } as const
  await show([slot('ab', 'Alpha', 'Bravo'), slot('cd', 'Comet', 'Delta', stage)])
  await expect.element(team('Alpha')).toBeVisible()
  await expect.element(team('Comet')).not.toBeInTheDocument()
})
