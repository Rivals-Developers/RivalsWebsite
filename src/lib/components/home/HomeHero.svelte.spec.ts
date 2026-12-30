import { page } from 'vitest/browser'
import { expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import HomeHero from './HomeHero.svelte'
import { resolveSeasonSchedule } from '#lib/seasons/schedule.ts'
import '../../../routes/layout.css'

const props = {
  season: null,
  upcomingSignup: {
    id: 's5',
    code: 'S5',
    name: 'Season 5',
    startsOn: '2027-01-03',
    logoUrl: null,
  },
  signupsOpen: true,
  rulebookPublished: true,
  faqPublished: true,
  calculatorOpen: true,
  hasActivePickem: false,
  featured: {
    id: 'm1',
    status: 'completed',
    best_of: 5,
    scheduled_at: '2026-11-15T23:30:00Z',
    team_a_score: 3,
    team_b_score: 0,
    team_a: { id: 'a', name: 'Virtuous.Proletariat', tag: 'VP', logo_url: null },
    team_b: { id: 'b', name: 'Lorax', tag: null, logo_url: null },
  },
  featuredKind: 'result' as const,
  seeds: {},
  stats: { teams: 0, players: 0, matchesPlayed: 0 },
  now: Date.parse('2026-12-29T00:00:00Z'),
}

it('shows team tags on phones and full names on wider screens', async () => {
  await page.viewport(390, 844)
  await render(HomeHero, props)
  await expect.element(page.getByText('VP', { exact: true })).toBeVisible()
  await expect.element(page.getByText('Virtuous.Proletariat')).not.toBeVisible()
  // No tag: the name stands in.
  await expect.element(page.getByText('Lorax').last()).toBeVisible()

  await page.viewport(1280, 800)
  await expect.element(page.getByText('Virtuous.Proletariat')).toBeVisible()
  await expect.element(page.getByText('VP', { exact: true })).not.toBeVisible()
})

it('says signups are open once, whether or not the start date is set', async () => {
  const { rerender } = await render(HomeHero, props)
  await expect.element(page.getByText('Signups open')).toBeVisible()
  await rerender({ upcomingSignup: { ...props.upcomingSignup, startsOn: null } })
  expect(page.getByText('Signups open').elements()).toHaveLength(1)
})

it('wraps the signups button in with the other hero buttons on phones', async () => {
  await page.viewport(390, 844)
  await render(HomeHero, props)
  const box = (name: string) =>
    page.getByRole('link', { name, exact: true }).element().getBoundingClientRect()
  await expect.element(page.getByRole('link', { name: 'Signups open' })).toBeVisible()
  // Two rows of two: calculator and signups, then rulebook and FAQ.
  expect(box('Signups open').top).toBe(box('Team calculator').top)
  expect(box('Signups open').left).toBeGreaterThan(box('Team calculator').left)
  expect(box('FAQ').top).toBe(box('Rulebook').top)
  expect(box('Rulebook').top).toBeGreaterThan(box('Signups open').top)

  // One row on desktop.
  await page.viewport(1280, 800)
  expect(box('FAQ').top).toBe(box('Team calculator').top)
})

it('wraps Predictions in with the other hero buttons on phones, and keeps the chip on desktop', async () => {
  const season = {
    id: 's4',
    code: 'S4',
    name: 'Season 4',
    startsOn: null,
    endsOn: null,
    logoUrl: null,
    schedule: resolveSeasonSchedule(null),
  }
  // Button labels per row, top to bottom.
  const rows = () => {
    const byTop = new Map<number, string[]>()
    for (const el of document.querySelectorAll('.hero-actions .btn')) {
      const { top, width } = el.getBoundingClientRect()
      if (width === 0) continue
      // One line of text.
      expect(el.clientHeight).toBeLessThan(56)
      expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth)
      const key = Math.round(top)
      byTop.set(key, [...(byTop.get(key) ?? []), el.textContent!.trim()])
    }
    return [...byTop.values()]
  }
  const inSeason = { ...props, hasActivePickem: true, season, upcomingSignup: null }

  // The hero's width on a 360px phone, inside the page padding.
  await page.viewport(328, 844)
  const { rerender } = await render(HomeHero, { ...inSeason, signupsOpen: false })
  expect(rows()).toEqual([['Standings'], ['Full schedule', 'Predictions']])
  await expect.element(page.getByText('Predictions are open')).not.toBeVisible()

  await rerender({ signupsOpen: true })
  expect(rows()).toEqual([
    ['Standings', 'Full schedule'],
    ['Signups open', 'Predictions'],
  ])

  await rerender({ upcomingSignup: props.upcomingSignup })
  expect(rows()).toEqual([
    ['Team calculator'],
    ['Signups open', 'Rulebook'],
    ['FAQ', 'Predictions'],
  ])

  await page.viewport(1280, 800)
  expect(rows()).toEqual([['Team calculator', 'Signups open', 'Rulebook', 'FAQ']])
  await expect.element(page.getByText('Predictions are open')).toBeVisible()
})
