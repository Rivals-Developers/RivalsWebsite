import { page, userEvent } from 'vitest/browser'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import type { GameState, GuessRow, PlayerStats } from '#lib/rivalsdle.ts'
import RivalsdlePage from './+page.svelte'

const { refreshAll } = vi.hoisted(() => ({ refreshAll: vi.fn(async () => {}) }))
vi.mock('$app/navigation', () => ({ refreshAll }))
vi.mock('$app/state', () => ({ page: { url: new URL('https://rivals.test/rivalsdle') } }))

const NAMES = ['Ash', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Falcon', 'Señor']
const players = NAMES.map((name) => ({ id: name.toLowerCase(), name }))
const day = '2026-12-26'
const stats: PlayerStats = {
  played: 4,
  solved: 3,
  streak: 3,
  bestStreak: 3,
  byGuesses: [0, 1, 2, 0, 0, 0],
  monthPoints: 20,
}

/** Falcon is the answer; anyone else has a lower rank and misses the rest. */
const row = (id: string): GuessRow => ({
  player: {
    id,
    name: players.find((p) => p.id === id)!.name,
    team: { name: 'Timber', tag: 'TMB', logo: null },
    agent: 'Jett',
    rank: 'Diamond 2',
    season: 3,
    acs: 201,
    finish: 4,
  },
  marks: Array.from({ length: 6 }, (_, clue) =>
    id === 'falcon'
      ? { result: 'match', direction: 0 }
      : { result: 'miss', direction: clue === 2 ? 1 : 0 }
  ),
})
function gameAfter(guesses: string[]): GameState {
  const solved = guesses.includes('falcon')
  const over = solved || guesses.length === 6
  return {
    day,
    number: 12,
    nextAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    rows: guesses.map(row),
    status: solved ? 'solved' : over ? 'missed' : 'playing',
    answer: over ? row('falcon') : null,
  }
}

const sent: string[][] = []
let reply: ((guesses: string[]) => Response) | null
const show = (guesses: string[], mine: PlayerStats | null = stats) =>
  render(RivalsdlePage, {
    params: {},
    form: null,
    data: { user: null, game: gameAfter(guesses), players, stats: mine },
  } as never)
const box = page.getByRole('combobox')
async function guess(name: string) {
  await userEvent.fill(box, name)
  await userEvent.keyboard('{Enter}')
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('rivalsdle-help', '1')
  sent.length = 0
  reply = null
  refreshAll.mockClear()
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { guesses } = JSON.parse(String(init.body))
    sent.push(guesses)
    return reply?.(guesses) ?? Response.json({ game: gameAfter(guesses), stats: null })
  })
})
afterEach(() => vi.unstubAllGlobals())

it('adds a guess under the last one and stops offering that player', async () => {
  show(['ash'])
  await expect.element(box).toHaveAttribute('placeholder', expect.stringContaining('Guess 2 of 6'))
  await guess('bir')
  await expect.element(page.getByRole('heading', { name: 'Birch' })).toBeVisible()
  expect(sent).toEqual([['ash', 'birch']])
  const names = page.getByRole('list', { name: 'Your guesses' }).getByRole('heading').elements()
  expect(names.map((n) => n.textContent)).toEqual(['Ash', 'Birch'])
  await expect.element(page.getByText('the answer is higher').first()).toBeInTheDocument()

  await box.click()
  await expect.element(page.getByRole('option', { name: 'Cedar' })).toBeVisible()
  await expect.element(page.getByRole('option', { name: 'Birch' })).not.toBeInTheDocument()
})

it('finds a name without its accents, and picks with the arrow keys', async () => {
  show([])
  await userEvent.fill(box, 'senor')
  await expect.element(page.getByRole('option', { name: 'Señor' })).toBeVisible()
  await userEvent.fill(box, '')
  await userEvent.keyboard('{ArrowDown}{Enter}')
  await expect.element(page.getByRole('heading', { name: 'Birch' })).toBeVisible()
})

it('shows the result once the tiles have turned over', async () => {
  show(['ash'], null)
  await guess('falcon')
  await expect.element(page.getByRole('heading', { name: 'Falcon' })).toBeVisible()
  expect(page.getByText('It’s Falcon!').elements()).toHaveLength(0)
  await expect.element(page.getByText('It’s Falcon!'), { timeout: 4000 }).toBeVisible()
  await expect.element(box).not.toBeInTheDocument()
})

it('copies a result that does not name anyone', async () => {
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  show(['ash', 'falcon'])
  await page.getByRole('button', { name: 'Copy for Discord' }).click()
  await expect.element(page.getByRole('button', { name: 'Copied' })).toBeVisible()
  const text = writeText.mock.calls[0][0]
  expect(text).toContain('Rivalsdle #12')
  expect(text).toContain('2/6')
  expect(text).toMatch(/<http.*\/rivalsdle>/)
  expect(text).not.toMatch(/Ash|Falcon/)
})

it('shows the answer under the guesses after a miss', async () => {
  show(['ash', 'birch', 'cedar', 'dogwood', 'elm', 'señor'], null)
  await expect.element(page.getByText('It was Falcon')).toBeVisible()
  await expect.element(page.getByText(/on the leaderboard/)).toBeVisible()
  await expect.element(page.getByRole('heading', { name: 'Answer: Falcon' })).toBeVisible()
})

it('keeps a guest’s guesses in the browser and brings them back', async () => {
  const first = await show([], null)
  await guess('ash')
  await expect.element(page.getByRole('heading', { name: 'Ash' })).toBeVisible()
  expect(JSON.parse(localStorage.getItem('rivalsdle')!)).toEqual({ day, guesses: ['ash'] })
  await first.unmount()
  show([], null)
  await expect.element(page.getByRole('heading', { name: 'Ash' })).toBeVisible()
})

it('moves a guest’s guesses to the account after login', async () => {
  localStorage.setItem('rivalsdle', JSON.stringify({ day, guesses: ['ash', 'gone'] }))
  reply = (guesses) => Response.json({ game: gameAfter(guesses), stats })
  show([])
  await expect.element(page.getByRole('heading', { name: 'Ash' })).toBeVisible()
  expect(sent).toEqual([['ash']])
  await vi.waitFor(() => expect(localStorage.getItem('rivalsdle')).toBeNull())
})

it('says why a guess failed, and loads the new player when the day is over', async () => {
  show(['ash'])
  reply = () => Response.json({ message: 'That day is over.' }, { status: 409 })
  await guess('birch')
  await expect.element(page.getByRole('alert')).toHaveTextContent('That day is over.')
  expect(refreshAll).toHaveBeenCalledOnce()
  expect(page.getByRole('heading', { name: 'Birch' }).elements()).toHaveLength(0)
})

it('explains the game on the first visit only', async () => {
  localStorage.clear()
  const first = await show([])
  await expect.element(page.getByRole('dialog', { name: 'How to play' })).toBeVisible()
  await first.unmount()
  show([])
  await expect.element(box).toBeVisible()
  expect(page.getByRole('dialog').elements()).toHaveLength(0)
})
