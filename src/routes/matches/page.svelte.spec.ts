import { page } from 'vitest/browser'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import Page from './+page.svelte'

// The matches feed reads its load data eagerly, so the props have to be real.
const emptyData = {
  matches: [],
  seeds: {},
  recentComments: [],
  loadFailed: false,
  unreachable: false,
  viewer: { isAdmin: false },
}

describe('/matches/+page.svelte', () => {
  it('should render h1', async () => {
    render(Page, { data: emptyData } as never)

    const heading = page.getByRole('heading', { level: 1 })
    await expect.element(heading).toBeInTheDocument()
  })

  it('groups upcoming matches by day with time-only cards, and results by week', async () => {
    const tomorrow = new Date(Date.now() + 26 * 3600_000)
    tomorrow.setHours(20, 0, 0, 0)
    const team = (id: string, name: string) => ({ id, name, tag: null, logo_url: null })
    const base = { best_of: 3, team_a_score: null, team_b_score: null, external: false }
    render(Page, {
      data: {
        ...emptyData,
        matches: [
          {
            ...base,
            id: 'up',
            status: 'scheduled',
            scheduled_at: tomorrow.toISOString(),
            team_a: team('a', 'Alpha'),
            team_b: team('b', 'Bravo'),
          },
          {
            ...base,
            id: 'done',
            status: 'completed',
            team_a_score: 2,
            team_b_score: 1,
            scheduled_at: '2026-08-09T01:00:00Z',
            team_a: team('c', 'Charlie'),
            team_b: team('d', 'Delta'),
          },
        ],
      },
    } as never)

    const day = tomorrow.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
    await expect.element(page.getByRole('heading', { level: 2, name: day })).toBeInTheDocument()
    await expect
      .element(page.getByRole('heading', { level: 2, name: /Week of/ }))
      .toBeInTheDocument()

    const upcomingMeta = page.getByRole('link').filter({ hasText: 'Alpha' })
    await expect
      .element(upcomingMeta)
      .not.toHaveTextContent(
        tomorrow.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      )
    await expect.element(upcomingMeta).toHaveTextContent(/8:00/)
  })
})
