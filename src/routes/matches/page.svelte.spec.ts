import { page } from 'vitest/browser'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import Page from './+page.svelte'
// The feed's layout, and so how far it scrolls, depends on the shared tokens.
import '../layout.css'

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
    await render(Page, { data: emptyData } as never)

    const heading = page.getByRole('heading', { level: 1 })
    await expect.element(heading).toBeInTheDocument()
  })

  it('groups upcoming matches by day with time-only cards, and results by week', async () => {
    const tomorrow = new Date(Date.now() + 26 * 3600_000)
    tomorrow.setHours(20, 0, 0, 0)
    const team = (id: string, name: string) => ({ id, name, tag: null, logo_url: null })
    const base = { best_of: 3, team_a_score: null, team_b_score: null, external: false }
    await render(Page, {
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
    const upcomingMeta = page.getByRole('link').filter({ hasText: 'Alpha' })
    await expect
      .element(upcomingMeta)
      .not.toMatchTextContent(
        tomorrow.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      )
    await expect.element(upcomingMeta).toMatchTextContent(/8:00/)

    await page.getByRole('button', { name: /Completed/ }).click()
    await expect
      .element(page.getByRole('heading', { level: 2, name: /Week of/ }))
      .toBeInTheDocument()
  })

  it('opens on upcoming soonest first, with live matches on top and past ones newest first', async () => {
    const team = (name: string) => ({ id: name, name, tag: null, logo_url: null })
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()
    const match = (name: string, status: string, scheduled_at: string | null) => ({
      id: name,
      status,
      scheduled_at,
      best_of: 3,
      team_a_score: status === 'completed' ? 2 : null,
      team_b_score: status === 'completed' ? 0 : null,
      external: false,
      team_a: team(name),
      team_b: team(`${name} opponent`),
    })
    await render(Page, {
      data: {
        ...emptyData,
        matches: [
          match('Older', 'completed', inDays(-20)),
          match('Undated', 'scheduled', null),
          match('Playing', 'scheduled', inDays(-1 / 24)),
          match('Unscored', 'scheduled', inDays(-2)),
          match('Later', 'scheduled', inDays(9)),
          match('Newer', 'completed', inDays(-3)),
          match('Next', 'scheduled', inDays(2)),
        ],
      },
    } as never)

    const live = page.getByRole('region', { name: 'Live now' })
    await expect.element(live.getByRole('link', { name: /Playing/ })).toBeInTheDocument()
    const listed = () =>
      [...document.querySelectorAll('.match-list a')].map((a) =>
        a.getAttribute('href')!.replace('/matches/', '')
      )
    expect(listed()).toEqual(['Next', 'Later', 'Undated'])
    await expect.element(page.getByRole('button', { name: /^All/ })).not.toBeInTheDocument()

    await page.getByRole('button', { name: /Completed/ }).click()
    await expect.poll(listed).toEqual(['Unscored', 'Newer', 'Older'])
    await expect
      .element(page.getByRole('link', { name: /Unscored/ }))
      .toMatchTextContent(/No score yet/)
    await expect.element(live).toBeInTheDocument()
  })

  it('draws a long feed in steps as the reader scrolls, with complete counts', async () => {
    const team = (name: string) => ({ id: name, name, tag: null, logo_url: null })
    // All in one past week, so a single group is longer than one step.
    const matches = Array.from({ length: 100 }, (_, i) => ({
      id: `m${i}`,
      status: 'completed',
      scheduled_at: new Date(Date.UTC(2025, 5, 4, 12, i)).toISOString(),
      best_of: 3,
      team_a_score: 2,
      team_b_score: 0,
      external: false,
      team_a: team(`Team ${i}`),
      team_b: team('Opponent'),
    }))
    await page.viewport(1280, 700)
    await render(Page, { data: { ...emptyData, matches } } as never)
    const cards = () => document.querySelectorAll('a.match-card').length

    await page.getByRole('button', { name: /Completed/ }).click()
    await expect.poll(cards).toBe(40)
    await expect.element(page.getByText('100 matches')).toBeInTheDocument()

    await expect
      .poll(() => {
        window.scrollTo(0, document.documentElement.scrollHeight)
        return cards()
      })
      .toBe(100)

    // Search still covers matches that were never drawn.
    await page.getByPlaceholder('Search teams...').fill('Team 0')
    await expect.poll(cards).toBe(1)
  })
})
