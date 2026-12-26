import { createRawSnippet } from 'svelte'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import PageLoading from './PageLoading.svelte'

type Target = { url: URL; route: { id: string } }
const state = vi.hoisted(() => ({
  page: { url: new URL('http://localhost/matches?tab=live') },
  navigating: { to: null as Target | null, type: null as string | null },
}))
vi.mock('$app/state', () => state)

const children = createRawSnippet(() => ({ render: () => '<p class="old-page">Old page</p>' }))
const goingTo = (path: string, id: string, type = 'link') =>
  Object.assign(state.navigating, {
    to: { url: new URL(path, 'http://localhost'), route: { id } },
    type,
  })
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const show = async () => {
  const { container } = await render(PageLoading, { children })
  return {
    skeleton: () => container.querySelector<HTMLElement>('[data-skeleton]'),
    oldPage: () => getComputedStyle(container.querySelector('.old-page')!).visibility,
  }
}

beforeEach(() => {
  Object.assign(state.navigating, { to: null, type: null })
})

it('waits before replacing the page, so quick pages never flash it', async () => {
  goingTo('/stats', '/stats')
  const { skeleton, oldPage } = await show()
  expect(skeleton()).toBeNull()
  expect(oldPage()).toBe('visible')
  await expect.poll(skeleton).not.toBeNull()
  // Hidden, not removed: its scroll position and any typed text survive a cancelled click.
  expect(oldPage()).toBe('hidden')
})

it.each([
  ['/matches/1', '/matches/[id]', 'match'],
  ['/players/1', '/players/[id]', 'profile'],
  ['/teams/1', '/teams/[id]', 'profile'],
  ['/stats', '/stats', 'table'],
  ['/scrims', '/scrims', 'list'],
  ['/faq', '/faq', 'plain'],
])('outlines the page being opened: %s', async (path, id, shape) => {
  goingTo(path, id)
  const { skeleton } = await show()
  await expect.poll(() => skeleton()?.dataset.skeleton).toBe(shape)
})

it.each([
  ['a filter on the same page', '/matches?tab=completed', 'link'],
  ['leaving the site', '/stats', 'leave'],
])('stays away for %s', async (_, path, type) => {
  goingTo(path, '/matches', type)
  const { skeleton, oldPage } = await show()
  await wait(400)
  expect(skeleton()).toBeNull()
  expect(oldPage()).toBe('visible')
})
