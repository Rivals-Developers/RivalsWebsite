import { page } from 'vitest/browser'
import { beforeEach, describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import '../layout.css'
import { buildPickemSlots, standardDoubleElim8Template } from '#lib/pickems.ts'
import { buildStageBrackets } from '#lib/seasons/stage-brackets.ts'
import Leaderboard from './+page.svelte'
import type { PageProps } from './$types'

const team = {
  id: 't1',
  name: 'Night Owls',
  tag: 'OWL',
  logo_url: null,
  org: null,
  disbanded: false,
  group: 'Group A',
  stats: {
    rank: 1,
    points: 5,
    series_played: 5,
    series_wins: 5,
    series_losses: 0,
    maps_played: 10,
    map_wins: 10,
    map_losses: 0,
    round_wins: 130,
    round_losses: 70,
    round_diff: 60,
    oog_wins: 0,
    oog_losses: 0,
    oog_points: 0,
  },
}

const bracket = {
  slots: buildPickemSlots({ seeds: [] }, standardDoubleElim8Template()),
  teams: {},
  matchIds: {},
  series: {},
}

function show(currentStage: 'lcq' | 'playoffs') {
  const data = {
    rows: [team],
    groups: ['Group A'],
    seeds: {},
    season: { id: 's1', name: 'Season 5', showPoints: true, showOutOfGroup: true },
    bracket,
    stageBrackets: buildStageBrackets([], { teamCount: 24, all: true }),
    currentStage,
    viewer: { isAdmin: false },
  }
  return render(Leaderboard, { data } as unknown as PageProps)
}

const tab = (name: string) => page.getByRole('button', { name, exact: true })
const standings = () => document.querySelector('.group-area')
const drawnBracket = () => page.getByText('Upper bracket')

describe('leaderboard tabs', () => {
  beforeEach(() => window.history.replaceState(null, '', window.location.pathname))

  it('keeps the standings below the bracket until playoffs are live', async () => {
    await show('lcq')
    await expect.element(tab('LCQ')).toHaveAttribute('aria-pressed', 'true')
    await expect.element(tab('Regular season')).not.toBeInTheDocument()
    expect(standings()).not.toBeNull()
  })

  it('moves the standings into a Regular season tab once playoffs are live', async () => {
    await show('playoffs')
    await expect.element(tab('Playoffs')).toHaveAttribute('aria-pressed', 'true')
    await expect.element(drawnBracket()).toBeVisible()
    expect(standings()).toBeNull()

    await tab('Regular season').click()
    await expect.element(page.getByRole('heading', { name: 'Regular season' })).toBeVisible()
    await expect.element(drawnBracket()).not.toBeInTheDocument()
    expect(standings()).not.toBeNull()
    expect(new URL(window.location.href).searchParams.get('stage')).toBe('regular')

    await tab('LCQ').click()
    expect(standings()).toBeNull()
  })
})
