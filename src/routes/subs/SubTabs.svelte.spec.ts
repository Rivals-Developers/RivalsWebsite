import { createRawSnippet } from 'svelte'
import { page, userEvent } from 'vitest/browser'
import { beforeEach, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import SubTabs from './SubTabs.svelte'

const text = (html: string) => createRawSnippet(() => ({ render: () => `<p>${html}</p>` }))
const props = { find: text('The finder'), available: text('The form') }
const tab = (name: string) => page.getByRole('tab', { name })

beforeEach(() =>
  window.history.replaceState(window.history.state, '', `${window.location.pathname}?match=m-1`)
)

it('opens on the finder, and keeps the tab in the link with the picks', async () => {
  render(SubTabs, props)
  await expect.element(page.getByText('The finder')).toBeVisible()
  await expect.element(page.getByText('The form')).not.toBeVisible()
  await tab('I can sub').click()
  await expect.element(page.getByText('The form')).toBeVisible()
  await expect.element(page.getByText('The finder')).not.toBeVisible()
  expect(window.location.search).toBe('?match=m-1&tab=available')
  await tab('Find a sub').click()
  expect(window.location.search).toBe('?match=m-1')
})

it('opens on the form from a link, and moves with the arrow keys', async () => {
  render(SubTabs, { ...props, start: 'available' })
  await expect.element(page.getByText('The form')).toBeVisible()
  await tab('I can sub').click()
  await userEvent.keyboard('{ArrowLeft}')
  await expect.element(tab('Find a sub')).toHaveFocus()
  await expect.element(tab('Find a sub')).toHaveAttribute('aria-selected', 'true')
  await expect.element(page.getByText('The finder')).toBeVisible()
})
