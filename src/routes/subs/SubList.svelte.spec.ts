import { page } from 'vitest/browser'
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import type { SubmitFunction } from '$app/forms'
import type { AvailableSub } from '#lib/subs.ts'
import type { PlayerFacts, RosterPlayer } from '#lib/subs-fit.ts'
import SubList from './SubList.svelte'

// The real one needs a running app. Like it, this keeps the handler from when the form appeared.
vi.mock('$app/forms', () => ({
  enhance(form: HTMLFormElement, submit: SubmitFunction) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const done = await submit({ formData: new FormData(form) } as Parameters<SubmitFunction>[0])
      await done?.({ result: { type: 'success', status: 200 } } as Parameters<typeof done>[0])
    })
  },
}))

const facts = (name: string, rating: number | null): PlayerFacts => ({
  name,
  riotId: null,
  rank: 'Diamond 1',
  peakRank: null,
  oldRank: false,
  rating,
  estimated: false,
  high: false,
  immortal: false,
  season: { acs: 210, kd: 1.1, maps: 6 },
  allTime: null,
  agents: ['Omen'],
  mainAgent: 'Omen',
})
const onTeam = (name: string, rating: number | null = 19): RosterPlayer => ({
  ...facts(name, rating),
  id: name.toLowerCase(),
  profileId: null,
})
const available = (name: string, rating: number | null, extra = {}): AvailableSub => ({
  ...facts(name, rating),
  profileId: name.toLowerCase(),
  days: [0, 1, 2, 3, 4, 5, 6],
  roles: ['Flex'],
  earliestStart: null,
  latestStart: null,
  availableUntil: '2099-01-01T00:00:00Z',
  team: null,
  teamMatches: [],
  discord: null,
  canMessage: true,
  ...extra,
})

const five = ['Ada', 'Bo', 'Cy', 'Dee', 'Gus'].map((name) => onTeam(name))
// Four 19s stay, so a sub fits from 18 to 23.
const props = {
  subs: [available('Pebble', 25), available('Quill', 20), available('Wren', 22)],
  limits: { minTotal: 94, maxTotal: 99, maxHighTotal: 63, maxImmortals: 3 },
  roster: five,
  matches: [
    {
      id: 'm-1',
      scheduledAt: '2098-12-17T01:00:00Z',
      bestOf: 3,
      opponent: 'Iron Foxes',
      opponentId: 't-2',
    },
  ],
  alreadyAsked: [] as string[],
  teamId: 't-1',
}
const button = (name: string | RegExp) => page.getByRole('button', { name })
const sent = () => {
  const form = document.querySelector<HTMLFormElement>('form[action="?/ask"]')!
  const data = new FormData(form)
  return { sub: data.get('profile_id'), out: data.get('out'), playing: data.getAll('playing') }
}

beforeEach(() => window.history.replaceState(window.history.state, '', window.location.pathname))

it('waits for who’s out, then puts the best sub who fits in their place', async () => {
  render(SubList, props)
  await expect.element(button(/^Ask .* to sub/)).toBeDisabled()
  await expect.element(page.getByRole('status')).toHaveTextContent('Pick who’s out first.')

  await button('Bo is out').click()
  await expect.element(page.getByText('In for Bo (19.00)')).toBeVisible()
  await expect.element(page.getByText('Total rating 98.00 fits.')).toBeVisible()
  await expect.element(button('Ask Wren to sub')).toBeEnabled()
  expect(sent()).toEqual({ sub: 'wren', out: 'bo', playing: [] })
  expect(window.location.search).toContain('out=bo')
})

it('says why a sub doesn’t fit, and steps through the subs in order', async () => {
  render(SubList, props)
  await button('Bo is out').click()
  await button(/Pebble/).click()
  await expect.element(page.getByText('Over the cap. Total rating 101.00')).toBeVisible()
  await expect.element(button('Ask Pebble to sub')).toBeDisabled()

  // Pebble is last, so the next one wraps around to the first.
  await button('Next sub').click()
  await expect.element(button('Ask Wren to sub')).toBeEnabled()
  await button('Previous sub').click()
  await expect.element(button('Ask Pebble to sub')).toBeDisabled()

  await page.getByRole('checkbox', { name: 'Only show subs who fit' }).click()
  await expect.element(button(/Pebble/)).not.toBeInTheDocument()
  await expect.element(button('Ask Wren to sub')).toBeEnabled()
})

it('has the next sub’s portrait loaded before the captain steps to them', async () => {
  const loaded = (agent: string) =>
    performance
      .getEntriesByType('resource')
      // Vite's dev server also requests each picture's url as a script.
      .some(
        (e) =>
          (e as PerformanceResourceTiming).initiatorType === 'img' &&
          e.name.includes(`portraits/${agent}`)
      )
  const subs = [
    available('Wren', 22, { mainAgent: 'Skye' }),
    available('Quill', 20, { mainAgent: 'Vyse' }),
  ]
  render(SubList, { ...props, subs })
  await expect.poll(() => loaded('omen')).toBe(true)
  expect(loaded('vyse')).toBe(false)
  await button('Bo is out').click()
  await expect.poll(() => loaded('vyse')).toBe(true)
  await expect.element(button('Ask Wren to sub')).toBeEnabled()
})

it('has a bigger roster pick its four, and swaps who’s out with a player on the field', async () => {
  render(SubList, { ...props, roster: [...five, onTeam('Hal')] })
  await button('Bo is out').click()
  await expect.element(button(/^Ask/)).toBeDisabled()
  for (const name of ['Ada', 'Cy', 'Dee', 'Gus'])
    await page.getByRole('checkbox', { name, exact: true }).click()
  await expect.element(page.getByRole('checkbox', { name: 'Hal' })).toBeDisabled()
  await expect.element(button(/^Ask/)).toBeEnabled()

  await button('Cy is out').click()
  await expect.element(page.getByText('In for Cy (19.00)')).toBeVisible()
  expect(sent()).toMatchObject({ out: 'cy', playing: ['ada', 'bo', 'dee', 'gus'] })
})

it('needs nobody out, and shows no ratings, before they are released', async () => {
  const unrated = <T extends PlayerFacts>(list: T[]) => list.map((p) => ({ ...p, rating: null }))
  render(SubList, {
    ...props,
    limits: null,
    roster: unrated(five),
    subs: unrated(props.subs),
  })
  await expect.element(button('Ask Pebble to sub')).toBeEnabled()
  await expect.element(page.getByText(/rating/i)).not.toBeInTheDocument()
  await button('Bo is out').click()
  await expect.element(page.getByText('Bo and Pebble compared')).toBeVisible()
  await expect.element(button('Ask Pebble to sub')).toBeEnabled()
})

it('remembers who was asked, and still lists subs without a match', async () => {
  const { rerender } = await render(SubList, { ...props, alreadyAsked: ['m-1:wren'] })
  await button('Bo is out').click()
  await expect.element(button('Asked Wren')).toBeDisabled()
  await expect.element(page.getByText('Your team already asked Wren')).toBeVisible()

  const newcomer = { ...available('Sable', 20), season: null }
  await rerender({ matches: [], roster: [], teamId: null, subs: [newcomer] })
  await expect.element(page.getByText('No league stats')).toBeVisible()
  await expect.element(page.getByText('This season', { exact: true })).not.toBeInTheDocument()
  await expect.element(page.getByLabelText('Day')).toBeVisible()
  await expect.element(button(/^Ask/)).not.toBeInTheDocument()
})

it('confirms for the sub who was asked, not the one shown first', async () => {
  render(SubList, props)
  await button('Bo is out').click()
  await button(/Quill/).click()
  await button('Ask Quill to sub').click()
  await expect.element(page.getByText('The bot sent Quill your Discord name.')).toBeVisible()
  await button(/^Wren/).click()
  await expect.element(button('Ask Wren to sub')).toBeEnabled()
})
