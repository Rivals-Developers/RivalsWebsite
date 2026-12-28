import { page } from 'vitest/browser'
import { expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import Demo from './+page.svelte'
import type { PageData } from './$types'

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/dev/veto-demo?a=Same&b=Same') },
}))
vi.mock('$app/navigation', () => ({ refreshAll: vi.fn(), goto: vi.fn() }))
vi.mock('#lib/supabase/realtime.ts', () => ({ getRealtimeClient: vi.fn() }))

const DEMO_POOL = ['Ascent', 'Bind', 'Haven', 'Icebox', 'Lotus', 'Pearl', 'Split']

it('keeps captain roles distinct when their display names match', async () => {
  const data: PageData = {
    user: null,
    navProfileId: null,
    viewerTeam: null,
    activeSeasonKind: 'rivals',
    hasActivePickem: false,
    signupsOpen: false,
    calculatorOpen: false,
    rulebookPublished: false,
    faqPublished: false,
    articlesPublished: false,
    unreadNotifications: 0,
    adminQueue: [],
    leagueTeams: [],
    art: {},
    scenes: {},
    plans: {},
    initial: {
      revision: 0,
      veto: {
        bestOf: 3,
        pool: DEMO_POOL,
        notice: null,
        prep: { ready: [], standIns: {}, coinWinnerId: null },
        run: {
          runId: 'demo-test',
          bestOf: 3,
          pool: DEMO_POOL,
          teamAId: 'demo-a',
          teamBId: 'demo-b',
          flippedAt: '2026-12-01T00:00:00Z',
          actions: [],
        },
      },
    },
  }
  await render(Demo, { data })

  const captainA = page.getByRole('button', { name: 'Team A captain, Same' })
  const captainB = page.getByRole('button', { name: 'Team B captain, Same' })
  const controls = page.getByRole('region', { name: 'Your choice' })
  await captainB.click()
  await expect.element(captainB).toHaveAttribute('aria-pressed', 'true')
  await expect.element(captainA).toHaveAttribute('aria-pressed', 'false')
  await expect.element(controls).not.toBeInTheDocument()

  await captainA.click()
  await expect.element(captainA).toHaveAttribute('aria-pressed', 'true')
  await expect.element(captainB).toHaveAttribute('aria-pressed', 'false')
  await expect.element(controls.getByRole('button', { name: 'Choose a map to ban' })).toBeVisible()
  await expect
    .element(page.getByRole('heading', { name: /Your turn · Same.*Ban a map/ }))
    .toBeVisible()
  await expect.element(page.getByText('vs Same', { exact: true })).toBeVisible()
})
