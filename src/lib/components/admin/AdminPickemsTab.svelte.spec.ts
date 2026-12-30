import { page } from 'vitest/browser'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'

import '../../../routes/layout.css'
import '#lib/styles/admin.css'
import type { PickemSeed } from '#lib/pickems.ts'
import AdminPickemsTab from './AdminPickemsTab.svelte'

const ids = ['a', 'b', 'c', 'd', 'e']
const seed = (n: number, teamId: string): PickemSeed => ({ seed: n, teamId })
const settled = [seed(1, 'd'), seed(2, 'c'), seed(3, 'b'), seed(4, 'e')]
const seedsIn = (order: string) => [...order].map((id, i) => seed(i + 1, id))

/** The standings order the teams a to e; `saved` is what a stored draft already has. */
async function open(options: { swissSeeds?: Record<string, PickemSeed[]>; saved?: PickemSeed[] }) {
  const onSavePickem = vi.fn()
  await render(AdminPickemsTab, {
    seasons: [
      { id: 's5', code: 's5', name: 'Season 5', starts_on: null, ends_on: null, is_active: true },
    ],
    seasonTeams: ids.map((id) => ({ id, name: `Team ${id}`, tag: null, season_id: 's5' })),
    standings: Object.fromEntries(ids.map((id, i) => [id, i + 1])),
    swissSeeds: options.swissSeeds,
    pickems: options.saved
      ? [
          {
            seasonId: 's5',
            format: 'bracket',
            title: 'Playoffs',
            status: 'draft',
            lockAt: null,
            seeds: options.saved,
            matches: [],
          },
        ]
      : [],
    onSavePickem,
  })
  return async () => {
    await page.getByRole('button', { name: /^save/i }).click()
    return onSavePickem.mock.lastCall![1].seeds
  }
}

const fill = (source: string) => page.getByRole('button', { name: `Fill top 4 from ${source}` })

describe('AdminPickemsTab top seeds', () => {
  it('fills from the 1-4 Swiss, whatever the standings say', async () => {
    const save = await open({ swissSeeds: { s5: settled }, saved: seedsIn('abcd') })
    await fill('1-4 Swiss').click()
    expect(await save()).toEqual(settled)
  })

  it('starts a new bracket with the Swiss seeds', async () => {
    const save = await open({ swissSeeds: { s5: settled } })
    expect(await save()).toEqual(settled)
  })

  it('never falls back to the standings before the Swiss settles a seed', async () => {
    const save = await open({ swissSeeds: { s5: [] } })
    await expect.element(fill('1-4 Swiss')).toBeDisabled()
    expect(await save()).toEqual([])
  })

  it('keeps hand-picked seeds the Swiss has not settled', async () => {
    const save = await open({
      swissSeeds: { s5: [seed(1, 'd'), seed(4, 'a')] },
      saved: seedsIn('abcd'),
    })
    await fill('1-4 Swiss').click()
    expect(await save()).toEqual([seed(1, 'd'), seed(2, 'b'), seed(3, 'c'), seed(4, 'a')])
  })

  it('uses the standings in a season without a Swiss', async () => {
    const save = await open({ saved: seedsIn('edcb') })
    await fill('standings').click()
    expect(await save()).toEqual(seedsIn('abcd'))
  })
})
