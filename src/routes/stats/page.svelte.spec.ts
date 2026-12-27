import { page } from 'vitest/browser'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import '../layout.css'
import Stats from './+page.svelte'
import type { PageData } from './$types'

const goto = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('$app/navigation', () => ({ goto, refreshAll: vi.fn() }))

const row = (id: string, name: string, acs: number, agents: string) => ({
  id,
  player_name: name,
  agents,
  acs,
  games: 2,
  games_won: 1,
  games_lost: 1,
})

const data = {
  batchId: 'b1',
  batch: { display_name: 'Season One' },
  isExternal: false,
  rows: [row('1', 'Alpha', 210, 'jett omen sova'), row('2', 'Bravo', 250, 'sage')],
  batches: [],
  events: [],
  viewer: null,
  initialQ: '',
  initialMinGames: null,
  initialSort: 'acs',
  initialDir: 'desc',
  initialRankSort: false,
  initialDisregardTier: false,
  initialChart: false,
} as unknown as PageData

const names = () =>
  [...document.querySelectorAll('tbody .player-link')].map((el) => el.textContent?.trim())

it('sorts by a stat and by agent count, and keeps the history entry intact', async () => {
  window.history.replaceState({ marker: 1 }, '')
  render(Stats, { data, params: {}, form: null } as never)
  await expect.poll(names).toEqual(['Bravo', 'Alpha'])
  await page.getByRole('button', { name: 'Agents' }).click()
  await expect.poll(names).toEqual(['Alpha', 'Bravo'])
  expect(window.location.search).toContain('sort=agents')
  expect(window.history.state).toEqual({ marker: 1 })
  for (const img of document.querySelectorAll('tbody img')) {
    expect(img.getAttribute('loading')).toBe('lazy')
  }
  // Ten default columns less SLR, which only external events have.
  expect(document.querySelectorAll('thead th.col-stat')).toHaveLength(9)
})

it('leads with performance columns, and keeps every filter behind one button on phones', async () => {
  await page.viewport(390, 844)
  render(Stats, { data, params: {}, form: null } as never)
  await expect.poll(names).toEqual(['Bravo', 'Alpha'])
  const heads = [...document.querySelectorAll('thead th.col-stat')].map((th) =>
    th.textContent?.replace(/[▲▼]/g, '').trim()
  )
  expect(heads.slice(0, 3)).toEqual(['ACS', 'K/D', 'ADR'])
  expect(heads.at(-1)).toBe('Agents')

  const minGames = page.getByRole('spinbutton', { name: 'Min games' })
  await expect.element(minGames).not.toBeInTheDocument()
  await page.getByRole('button', { name: 'Filters' }).click()
  await expect.element(minGames).toBeVisible()
  await expect.element(page.getByRole('button', { name: 'Columns' })).toBeVisible()
  await page.viewport(1280, 800)
})
