import { page } from 'vitest/browser'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'

import AdminDashboardShellTestHost from './AdminDashboardShellTestHost.svelte'
import '../../../routes/layout.css'

describe('AdminDashboardShell', () => {
  it('renders dashboard chrome, counts, status messages, and slot content', async () => {
    await render(AdminDashboardShellTestHost)

    await expect.element(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeInTheDocument()
    await expect.element(page.getByRole('tab', { name: 'Users 3' })).toBeInTheDocument()
    await expect.element(page.getByRole('tab', { name: 'Teams 2' })).toBeInTheDocument()
    await expect.element(page.getByText('Something went wrong')).toBeInTheDocument()
    await expect.element(page.getByText('Saved successfully')).toBeInTheDocument()
    await expect.element(page.getByText('Admin body content')).toBeInTheDocument()
  })

  it('keeps status messages on screen when scrolled down to a save button', async () => {
    await render(AdminDashboardShellTestHost, { tall: true })
    window.scrollTo(0, 2500)

    await expect.poll(() => window.scrollY).toBeGreaterThan(2000)
    await expect.element(page.getByText('Something went wrong')).toBeInViewport()
    await expect.element(page.getByText('Saved successfully')).toBeInViewport()
  })

  it('gives each waiting queue its own button and opens that tab', async () => {
    const onTabChange = vi.fn()
    await render(AdminDashboardShellTestHost, { moderation: 2, signups: 5, onTabChange })

    await page.getByRole('button', { name: '5 to review in Signups' }).click()
    await page.getByRole('button', { name: '2 to review in Moderation' }).click()
    await expect.poll(() => onTabChange.mock.calls).toEqual([['signups'], ['moderation']])
  })

  it('shows no waiting row when nothing is waiting', async () => {
    await render(AdminDashboardShellTestHost)

    await expect.element(page.getByRole('button', { name: /to review/ })).not.toBeInTheDocument()
  })

  it('separates import links from non-import tools', async () => {
    await render(AdminDashboardShellTestHost)

    const importGroup = page.getByRole('group', { name: 'Import' })
    const toolsGroup = page.getByRole('group', { name: 'Tools' })

    await expect.element(importGroup.getByRole('link', { name: 'Standings' })).toBeInTheDocument()
    await expect.element(importGroup.getByRole('link', { name: 'Matches' })).toBeInTheDocument()
    await expect.element(importGroup.getByRole('link', { name: 'Stats' })).toBeInTheDocument()

    await expect.element(toolsGroup.getByRole('link', { name: 'Identities' })).toBeInTheDocument()
    await expect.element(toolsGroup.getByRole('link', { name: 'Stat Aliases' })).toBeInTheDocument()
    await expect
      .element(toolsGroup.getByRole('link', { name: 'Rulebook & FAQ' }))
      .toBeInTheDocument()
    await expect
      .element(toolsGroup.getByRole('link', { name: 'Team calculator' }))
      .toBeInTheDocument()
  })
})
