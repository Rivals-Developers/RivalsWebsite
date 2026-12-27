import { page } from 'vitest/browser'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { searchPalette } from '#lib/stores/search.svelte.ts'
import Header from './Header.svelte'

vi.mock('#lib/scrims/enabled.ts', () => ({ scrimsEnabled: () => false }))
vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/'), data: { user: null }, route: { id: '/' } },
}))
vi.mock('$app/navigation', () => ({ afterNavigate: vi.fn(), refreshAll: vi.fn(), goto: vi.fn() }))

beforeEach(() => {
  searchPalette.open = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ players: [], teams: [] }))
  )
})

const dialog = () => page.getByRole('dialog', { name: 'Search players and teams' })

it('opens search from the button, focused', async () => {
  render(Header)
  expect(dialog().query()).toBeNull()
  await page.getByRole('button', { name: 'Search players and teams' }).click()
  await expect.element(dialog()).toBeVisible()
  await expect.element(page.getByRole('combobox')).toHaveFocus()
})

it('opens on / and Ctrl K, closes on Escape', async () => {
  render(Header)
  const press = (init: KeyboardEventInit) =>
    window.dispatchEvent(new KeyboardEvent('keydown', { ...init, cancelable: true }))
  for (const shortcut of [{ key: '/' }, { key: 'k', ctrlKey: true }]) {
    press(shortcut)
    await expect.element(dialog()).toBeVisible()
    press({ key: 'Escape' })
    await expect.poll(() => dialog().query()).toBeNull()
  }
})

it('groups what members do apart from what anyone looks up', async () => {
  render(Header)
  await page.getByRole('button', { name: 'Open menu' }).click()
  const groups = [...document.querySelectorAll('#mobile-menu .mobile-group')].map((group) =>
    [...group.querySelectorAll('.mobile-link')].map((link) => link.textContent?.trim())
  )
  expect(groups).toContainEqual(['Leaderboard', 'Stats'])
  expect(groups).toContainEqual(['Subs'])
})
