import { page } from 'vitest/browser'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { load } from './+page'
import ScrimsPage from './+page.svelte'

vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/scrims') } }))

const me = { id: 'team-a', name: 'Alpha', tag: null, logo_url: null }
const server = { art: {}, mapOptions: [], publicRequests: [], signedIn: true, board: null }
const board = { me, requests: [], sent: [] }
const loaded = async (data: object) =>
  ({ data: await load({ data: { ...server, ...data } } as never) }) as never

it('gives signed-out visitors the read-only board without loading the signed-in one', async () => {
  const props = await loaded({ signedIn: false })
  expect(props).toHaveProperty('data.SignedInBoard', null)
  await render(ScrimsPage, props)
  await expect.element(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible()
  await expect.element(page.getByRole('tab', { name: /Post your time/ })).not.toBeInTheDocument()
})

it('keeps the signed-in board up when a reload finds the session has ended', async () => {
  const { rerender } = await render(ScrimsPage, await loaded({ board }))
  const post = page.getByRole('tab', { name: /Post your time/ })
  await expect.element(post).toBeVisible()
  await rerender(await loaded({ signedIn: false }))
  await expect.element(post).toBeVisible()
})
