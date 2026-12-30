import { expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { resolveSeasonSchedule } from '#lib/seasons/schedule.ts'
import './layout.css'
import Home from './+page.svelte'

const HOUR = 3600_000
const at = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString()
const team = (name: string) => ({ id: name, name, tag: null, logo_url: null })
const match = (name: string, hours: number, extra: object = {}) => ({
  id: name,
  status: 'scheduled',
  best_of: 3,
  scheduled_at: at(hours),
  team_a_score: 0,
  team_b_score: 0,
  designation: null,
  team_a: team(name),
  team_b: team(`${name} opponent`),
  streams: [] as { stream_url: string }[],
  ...extra,
})

const season = {
  id: 's1',
  code: 's1',
  name: 'Season One',
  startsOn: null,
  endsOn: null,
  logoUrl: null,
  schedule: resolveSeasonSchedule(null),
}
const show = (data: object) =>
  render(Home, {
    data: {
      season,
      upcomingSignup: null,
      upcoming: [],
      recentResults: [],
      upcomingAll: null,
      recentResultsAll: null,
      seeds: {},
      odds: {},
      standings: [],
      stats: { teams: 4, players: 20, matchesPlayed: 3 },
      latestArticles: [],
      unreachable: false,
      ...data,
    },
  } as never)

const title = () => document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim()
const card = () => {
  const el = document.querySelector('a.feature-card')
  return { href: el?.getAttribute('href'), text: el?.textContent?.replace(/\s+/g, ' ').trim() }
}
const listed = () =>
  [...document.querySelectorAll('a.match-card')].map((a) =>
    a.getAttribute('href')!.replace('/matches/', '')
  )

it('leads with the streamed live match and lists the rest once', async () => {
  const stream = [{ stream_url: 'https://example.com/live' }]
  await show({
    upcoming: [
      match('Stale', -48),
      match('Marked', -2, { status: 'live' }),
      match('Streamed', -1, { status: 'live', streams: stream, team_a_score: 1 }),
      match('Next', 24),
    ],
  })
  expect(title()).toBe('Streamed vs Streamed opponent')
  expect(card().text).toContain('1–0')
  expect(document.querySelector('a[href="https://example.com/live"]')).not.toBeNull()
  expect(listed()).toEqual(['Marked', 'Next'])
})

it('shows a match past its start time over the next one, without a 0–0 score', async () => {
  await show({ upcoming: [match('Stale', -48), match('Tonight', -1), match('Next', 24)] })
  expect(title()).toBe('The race for Season One is on')
  expect(card().href).toBe('/matches/Tonight')
  expect(card().text).toContain('vs')
  expect(card().text).not.toContain('0–0')
})

it('shows the next match and leaves out one left unfinished days ago', async () => {
  await show({ upcoming: [match('Stale', -48), match('Next', 24)] })
  expect(card().href).toBe('/matches/Next')
  expect(listed()).toEqual([])
})

it('keeps the signup hero while the next season takes signups', async () => {
  await show({
    upcoming: [match('Next', 24)],
    upcomingSignup: { id: 's2', code: 's2', name: 'Season Two', startsOn: null, logoUrl: null },
  })
  expect(title()).toBe('Season Two signups are open')
  expect(card().href).toBe('/matches/Next')
})

const standings = [
  { id: 't1', name: 'Timber', logo_url: null, rank: 1 },
  { id: 't2', name: 'Units', logo_url: null, rank: 2 },
]
const ranked = () =>
  [...document.querySelectorAll('.home-side ol a')].map((a) =>
    a.textContent?.replace(/\s+/g, ' ').trim()
  )

it('lists the standings beside the matches, in order', async () => {
  await show({ upcoming: [match('Next', 24)], standings })
  expect(ranked()).toEqual(['1 Timber', '2 Units'])
})

it('leaves the standings out before the season has any, and during signups', async () => {
  await show({ upcoming: [match('Next', 24)] })
  expect(document.querySelector('.home-side')).toBeNull()
  await show({
    upcoming: [match('Next', 24)],
    standings,
    upcomingSignup: { id: 's2', code: 's2', name: 'Season Two', startsOn: null, logoUrl: null },
  })
  expect(ranked()).toEqual([])
})

it('lists more recent results beside the standings than without them', async () => {
  const recentResults = [1, 2, 3, 4, 5, 6].map((n) =>
    match(`Result${n}`, -24 * n, { status: 'completed', team_a_score: 2 })
  )
  const { unmount } = await show({ recentResults, standings })
  expect(card().href).toBe('/matches/Result1')
  expect(listed()).toEqual(['Result2', 'Result3', 'Result4', 'Result5', 'Result6'])
  await unmount()

  const short = await show({ recentResults })
  expect(listed()).toEqual(['Result2', 'Result3'])
  await short.unmount()

  await show({ upcoming: [match('Next', 24), match('Later', 48)], recentResults, standings })
  expect(listed()).toEqual(['Later', 'Result1', 'Result2', 'Result3', 'Result4'])
})
