import { page } from 'vitest/browser'
import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import Page from './+page.svelte'
import '../../layout.css'

const team = (id: string, name: string) => ({ id, name, tag: null, logo_url: null })
const row = (name: string, teamId: string, kills: number) => ({
  profile_id: null,
  player_name: name,
  team_id: teamId,
  agents: '',
  kills,
  clutch_breakdown: null,
})
const map = (n: number, name: string, kills: number) => ({
  id: `m${n}`,
  map_label: `Map ${n}`,
  map_name: name,
  map_image: null,
  team_a_rounds: 13,
  team_b_rounds: 7,
  stats: [row('Ace', 'a', kills), row('Bolt', 'b', 5)],
})

const data = {
  match: {
    id: 'match',
    status: 'completed',
    best_of: 3,
    scheduled_at: '2026-12-01T02:00:00Z',
    team_a_id: 'a',
    team_b_id: 'b',
    team_a: team('a', 'Alpha'),
    team_b: team('b', 'Bravo'),
    team_a_score: 2,
    team_b_score: 0,
    has_real_stats: true,
    maps: [map(1, 'Ascent', 21), map(2, 'Bind', 22)],
    total_stats: [row('Ace', 'a', 43), row('Bolt', 'b', 10)],
  },
  preview: Promise.resolve(null),
  comments: [],
  seeds: {},
  viewer: null,
}

describe('/matches/[id]/+page.svelte', () => {
  it('switches between each map and the series total from the map strip', async () => {
    await page.viewport(1280, 900)
    await render(Page, { data } as never)
    const strip = page.getByRole('navigation', { name: 'Maps' })
    const total = strip.getByRole('button', { name: 'Series total' })
    const bind = strip.getByRole('button', { name: 'Bind' })

    await expect.element(total).toHaveAttribute('aria-pressed', 'true')
    await expect.element(page.getByRole('cell', { name: '43' })).toBeVisible()

    await bind.click()
    await expect.element(bind).toHaveAttribute('aria-pressed', 'true')
    await expect.element(total).toHaveAttribute('aria-pressed', 'false')
    await expect.element(page.getByRole('cell', { name: '22' })).toBeVisible()

    await total.click()
    await expect.element(page.getByRole('cell', { name: '43' })).toBeVisible()

    // The strip is the only picker, and its total is narrower than a map.
    expect(page.getByRole('button', { name: 'Bind' }).elements()).toHaveLength(1)
    const width = (el: Element) => el.getBoundingClientRect().width
    expect(width(total.element())).toBeLessThan(width(bind.element()) / 2)
  })
})
