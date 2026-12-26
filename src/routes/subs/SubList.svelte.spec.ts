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
  alreadyAsked: [] as string[],
  teamId: 't-1',
  sender: { captain: 'Cap', team: 'Alpha', discord: 'cap.tain' },
}
const button = (name: string | RegExp) => page.getByRole('button', { name })
const linked = () => Object.fromEntries(new URLSearchParams(window.location.search))
const asks = () =>
  new FormData(document.querySelector<HTMLFormElement>('form[action="?/ask"]')!).get('profile_id')

beforeEach(async () => {
  await page.viewport(1200, 900)
  window.history.replaceState(window.history.state, '', window.location.pathname)
})

it('waits for who to cover for, then puts the best sub who fits in their place', async () => {
  render(SubList, props)
  await expect.element(button(/^Ask .* to join/)).not.toBeInTheDocument()
  await expect
    .element(page.getByText('Who should your sub cover for?', { exact: false }))
    .toBeVisible()

  await button('Cover for Bo').click()
  await expect.element(page.getByText('In for Bo (19.00)')).toBeVisible()
  await expect.element(page.getByText('Total rating 98.00 fits.')).toBeVisible()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
  expect(asks()).toBe('wren')
  expect(window.location.search).toContain('out=bo')
})

it('says why a sub doesn’t fit, and steps through the subs in order', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await page.getByText('Breaks a limit in this lineup (1)').click()
  await button(/Pebble/).click()
  await expect.element(page.getByText('Over the cap. Total rating 101.00')).toBeVisible()
  await expect.element(page.getByText('They may still cover for another teammate.')).toBeVisible()

  // Pebble is last, so the next one wraps around to the first.
  await button('Next sub').click()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
  await button('Previous sub').click()
  await expect.element(button('Ask Pebble to join')).toBeEnabled()

  await page.getByRole('checkbox', { name: 'Only show subs who fit' }).click()
  await expect.element(button(/Pebble/)).not.toBeInTheDocument()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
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
  await button('Cover for Bo').click()
  await expect.poll(() => loaded('vyse')).toBe(true)
  await expect.element(button('Ask Wren to join')).toBeEnabled()
})

it('has a bigger roster pick its four, and swaps who’s out with a player on the field', async () => {
  render(SubList, { ...props, roster: [...five, onTeam('Hal')] })
  await button('Cover for Bo').click()
  await expect.element(button(/^Ask/)).not.toBeInTheDocument()
  for (const name of ['Ada', 'Cy', 'Dee', 'Gus'])
    await page.getByRole('checkbox', { name, exact: true }).click()
  await expect.element(page.getByRole('checkbox', { name: 'Hal' })).toBeDisabled()
  await expect.element(button(/^Ask/)).toBeEnabled()

  await button('Cover for Cy').click()
  await expect.element(page.getByText('In for Cy (19.00)')).toBeVisible()
  expect(linked()).toEqual({ out: 'cy', playing: 'ada,bo,dee,gus' })
})

it('needs nobody out, and shows no ratings, before they are released', async () => {
  const unrated = <T extends PlayerFacts>(list: T[]) => list.map((p) => ({ ...p, rating: null }))
  render(SubList, {
    ...props,
    limits: null,
    roster: unrated(five),
    subs: unrated(props.subs),
  })
  await expect.element(button('Ask Pebble to join')).toBeEnabled()
  await expect.element(page.getByText(/rating/i)).not.toBeInTheDocument()
  await button('Cover for Bo').click()
  await expect.element(page.getByText('Bo and Pebble compared')).toBeVisible()
  await expect.element(button('Ask Pebble to join')).toBeEnabled()
})

it('remembers who was asked, and still lists subs without a team', async () => {
  const { rerender } = await render(SubList, { ...props, alreadyAsked: ['wren'] })
  await button('Cover for Bo').click()
  await button(/^Wren/).click()
  await expect.element(button('Asked Wren')).toBeDisabled()
  await expect.element(page.getByText('Your team already asked Wren to join.')).toBeVisible()

  const newcomer = { ...available('Sable', 20), season: null }
  await rerender({ roster: [], teamId: null, subs: [newcomer] })
  await expect.element(page.getByText('No league stats')).toBeVisible()
  await expect.element(page.getByText('This season', { exact: true })).not.toBeInTheDocument()
  await expect.element(button(/^Ask/)).not.toBeInTheDocument()
})

it('confirms for the sub who was asked, not the one shown first', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await button(/Quill/).click()
  await button('Ask Quill to join').click()
  await expect.element(page.getByText('The bot sent Quill your Discord name.')).toBeVisible()
  await button(/^Wren/).click()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
})

it('recommends an exact role ahead of Flex and can restart selection', async () => {
  render(SubList, {
    ...props,
    subs: [available('Wren', 22), available('Quill', 20, { roles: ['Controller'] })],
  })
  await button('Cover for Bo').click()
  await page.getByRole('button', { name: 'Controller', exact: true }).click()
  await expect.element(button('Ask Quill to join')).toBeEnabled()
  await page.getByRole('searchbox').fill('wrEN')
  await expect.element(button('Ask Wren to join')).toBeEnabled()
  await button('Change').click()
  await expect.element(page.getByRole('searchbox')).not.toBeInTheDocument()
  expect(window.location.search).not.toContain('out=')
})

it('picks a replacement from the mobile sheet and returns to the lineup', async () => {
  await page.viewport(390, 844)
  render(SubList, props)
  await button('Cover for Bo').click()
  await button('Browse subs').click()
  await page.getByRole('dialog').getByRole('button', { name: /Quill/ }).click()
  await expect.element(page.getByRole('dialog')).not.toBeInTheDocument()
  await expect.element(button('Ask Quill to join')).toBeEnabled()
})

it('says on the phone page why nobody is listed, and clears the filters there', async () => {
  await page.viewport(390, 844)
  const { rerender } = await render(SubList, { ...props, subs: [] })
  await button('Cover for Bo').click()
  // The closed sheet says it too.
  await expect.element(page.getByText('Nobody is looking for a team yet').first()).toBeVisible()

  await rerender({ subs: props.subs })
  await button('Browse subs').click()
  await page.getByRole('searchbox').fill('zzz')
  await button('Done').click()
  await expect.element(page.getByText('No matching subs').first()).toBeVisible()
  await button('Clear filters').click()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
})

it('starts with a sub who can still be asked', async () => {
  const subs = [
    available('Wren', 22),
    available('Moss', 21, { canMessage: false }),
    available('Quill', 20),
  ]
  render(SubList, { ...props, subs, alreadyAsked: ['wren'] })
  await button('Cover for Bo').click()
  await expect.element(button('Ask Quill to join')).toBeEnabled()
})

it('keeps who’s playing when the captain changes who’s out', async () => {
  render(SubList, { ...props, roster: [...five, onTeam('Hal')] })
  await button('Cover for Bo').click()
  for (const name of ['Ada', 'Cy', 'Dee', 'Gus'])
    await page.getByRole('checkbox', { name, exact: true }).click()
  await expect.element(page.getByText('Pick another teammate to compare with them.')).toBeVisible()
  await button('Change').click()
  await button('Cover for Hal').click()
  await expect.element(page.getByText('In for Hal (19.00)')).toBeVisible()
  expect(linked()).toEqual({ out: 'hal', playing: 'ada,cy,dee,gus' })
})

it('drops the search and role when who’s out changes', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await page.getByRole('button', { name: 'Controller', exact: true }).click()
  await page.getByRole('searchbox').fill('quill')
  await button('Cover for Ada').click()
  await expect.element(page.getByRole('searchbox')).toHaveValue('')
  await expect
    .element(page.getByRole('button', { name: 'Controller', exact: true }))
    .toHaveAttribute('aria-pressed', 'false')
})

it('keeps the fit and the ask together at the bottom of a phone', async () => {
  await page.viewport(390, 844)
  render(SubList, props)
  await button('Cover for Bo').click()
  const bar = () => document.querySelector('form[action="?/ask"]')?.textContent
  await expect.poll(bar).toContain('Total rating 98.00 fits.')
  await button('Ask Wren to join').click()
  await expect.poll(bar).toContain('The bot sent Wren your Discord name.')
})

const titles = () =>
  [...document.querySelectorAll('.bench h3, .bench summary')].map((e) => e.textContent?.trim())

it('puts subs who play the missing role first, and says why', async () => {
  const subs = [
    available('Wren', 22),
    available('Quill', 20, { roles: ['Controller'] }),
    available('Moss', 21, { rating: null }),
    available('Pebble', 25),
  ]
  render(SubList, { ...props, subs })
  await button('Cover for Bo').click()
  await expect.element(button('Ask Quill to join')).toBeEnabled()
  await expect.element(page.getByText('Plays Controller, like Bo.')).toBeVisible()
  expect(titles()).toEqual([
    'More filters',
    'Best matches · 1',
    'Also fit · 1',
    'Check with an admin · 1',
    'Breaks a limit in this lineup (1)',
  ])
  await button('Next sub').click()
  await expect.element(button('Ask Wren to join')).toBeEnabled()
  await expect.element(page.getByText('like Bo.')).not.toBeInTheDocument()
})

it('recommends nobody when the agent of whoever is out is unknown', async () => {
  const roster = five.map((p) => ({ ...p, mainAgent: null }))
  render(SubList, { ...props, roster })
  await button('Cover for Bo').click()
  await expect
    .poll(titles)
    .toEqual(['More filters', 'Fits · 2', 'Breaks a limit in this lineup (1)'])
})

it('goes on to the next sub after an ask, and lists who was asked', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await expect.element(page.getByText('Asked to join')).not.toBeInTheDocument()
  await button('Ask Wren to join').click()
  await expect.element(page.getByText('Asked to join: Wren')).toBeVisible()
  await button('Try Quill next').click()
  await expect.element(button('Ask Quill to join')).toBeEnabled()
  await button('Ask Quill to join').click()
  await expect.element(page.getByText('Asked to join: Wren, Quill')).toBeVisible()
  // Pebble doesn't fit, so there is nobody left to try.
  await expect.element(button(/^Try/)).not.toBeInTheDocument()
})

it('counts players asked who are no longer listed', async () => {
  render(SubList, { ...props, alreadyAsked: ['wren', 'gone'] })
  await expect.element(page.getByText('Asked to join: Wren and 1 no longer listed')).toBeVisible()
})

it('shows the message before it is sent', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await page.getByText('Preview the message').click()
  const message = page.getByRole('blockquote')
  await expect
    .element(message)
    .toMatchTextContent(/Cap wants to sign you to Alpha as their substitute/)
  await expect.element(message).toMatchTextContent(/If you’re interested, message @cap\.tain\./)
})

it('says what would fit when nobody does', async () => {
  const subs = [available('Pebble', 25), available('Moss', null)]
  const { rerender } = await render(SubList, { ...props, subs })
  await button('Cover for Bo').click()
  const help = page.getByRole('region', { name: 'Nobody listed is a sure fit' })
  await expect.element(help).toMatchTextContent(/You need a sub rated 18\.00 to 23\.00\./)
  await expect
    .element(help)
    .toMatchTextContent(/1 breaks a rating limit · 1 to check with an admin/)

  // A filter hiding everyone who fits is a different problem.
  await rerender({ subs: props.subs })
  await expect.element(help).not.toBeInTheDocument()
  await page.getByRole('searchbox').fill('pebble')
  await expect.element(button('Ask Pebble to join')).toBeEnabled()
  await expect.element(help).not.toBeInTheDocument()
})

it('keeps the day and rank limits under More filters, and says when one is set', async () => {
  render(SubList, props)
  await button('Cover for Bo').click()
  await expect.element(page.getByLabelText('Lowest rank')).not.toBeVisible()
  await page.getByText('More filters').click()
  await page.getByLabelText('Lowest rank').selectOptions('Gold')
  await expect.element(page.getByText('More filters (1 on)')).toBeVisible()
})

it('keeps the comparison and the ask button together beside the list', async () => {
  await page.viewport(1200, 900)
  await render(SubList, props)
  await button('Cover for Bo').click()
  const panel = page.getByRole('region', { name: 'Picked sub' })
  await expect.element(panel.getByRole('table')).toBeVisible()
  await expect.element(panel.getByRole('button', { name: /^Ask .+ to join$/ })).toBeVisible()
  expect(panel.element().parentElement?.querySelector('.bench')).not.toBeNull()
})
