import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-svelte'
import SearchPalette from './SearchPalette.svelte'

const team = (n: number, season: number) => ({
  id: `s${season}-${n}`,
  name: `Squad ${String(n).padStart(2, '0')}`,
  tag: null,
  logoUrl: null,
  season: `Rivals Season ${season}`,
  seasonStartsOn: null,
  external: false,
})

const teams = [5, 4].flatMap((season) => Array.from({ length: 24 }, (_, i) => team(i + 1, season)))
const players = [4, 5].map((season) => ({
  id: `p${season}`,
  name: `Player ${season}`,
  riotIds: [],
  avatarUrl: null,
  team: 'Squad 01',
  teamSeason: `Rivals Season ${season}`,
  history: [{ team: 'Squad 01', season: `Rivals Season ${season}` }],
}))

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ players, teams }))
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('SearchPalette', () => {
  it('lists every team of a season and keeps the highlighted one in view', async () => {
    render(SearchPalette, { open: true })

    await page.getByRole('combobox', { name: 'Search players' }).fill('season 4')
    await expect.element(page.getByText('Rivals Season 4 teams (24)')).toBeVisible()
    expect(page.getByRole('listbox').getByRole('option').elements()).toHaveLength(24)

    // Up from the first result wraps to the last, which starts out scrolled off.
    await userEvent.keyboard('{ArrowUp}')
    await expect.element(page.getByRole('option', { name: 'Squad 24' })).toBeInViewport()
  })

  it('filters by season and by players or teams without typing', async () => {
    render(SearchPalette, { open: true })

    await page.getByLabelText('Season').selectOptions('Rivals Season 4')
    await expect.element(page.getByText('Rivals Season 4 teams (24)')).toBeVisible()

    await page.getByRole('button', { name: 'Players', exact: true }).click()
    await expect.element(page.getByText('Rivals Season 4 players (1)')).toBeVisible()
    await expect.element(page.getByRole('option', { name: 'Player 4' })).toBeVisible()

    await page.getByRole('button', { name: 'Teams', exact: true }).click()
    await page.getByRole('combobox', { name: 'Search players' }).fill('zzz')
    await expect.element(page.getByText('No teams match “zzz” in Rivals Season 4.')).toBeVisible()
  })
})
