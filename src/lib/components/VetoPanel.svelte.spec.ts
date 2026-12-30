import { page, userEvent } from 'vitest/browser'
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import VetoPanel from './VetoPanel.svelte'
import {
  vetoStep,
  type VetoActionRow,
  type VetoCommand,
  type VetoSnapshot,
  type VetoState,
} from '#lib/matches/veto.ts'

const { refreshAll, realtime } = vi.hoisted(() => ({
  refreshAll: vi.fn(),
  realtime: { refresh: async () => {} },
}))
vi.mock('$app/navigation', () => ({ refreshAll }))
vi.mock('#lib/supabase/realtime.ts', () => ({
  getRealtimeClient: () => ({
    channel: () => {
      const channel = {
        on: (_type: string, _event: unknown, refresh: () => Promise<void>) => {
          realtime.refresh = refresh
          return channel
        },
        subscribe: () => channel,
      }
      return channel
    },
    removeChannel: vi.fn(),
  }),
}))

afterEach(() => vi.unstubAllGlobals())

const openSnap = (pool: string[]): VetoSnapshot => ({
  bestOf: 1,
  pool,
  notice: null,
  prep: { ready: [], standIns: {}, coinWinnerId: null },
  run: {
    runId: 'test-run',
    bestOf: 1,
    pool,
    teamAId: 'a',
    teamBId: 'b',
    flippedAt: '2026-11-29T00:00:00Z',
    actions: [],
  },
})
const setActions = (snap: VetoSnapshot, actions: VetoActionRow[]) => ({
  ...snap,
  run: { ...snap.run!, actions },
})

it('confirms the exact turn and lets admins undo the completed veto', async () => {
  await page.viewport(1280, 900)
  let snap: VetoSnapshot = openSnap(['Haven', 'Lotus'])
  let revision = 1
  const first = { revision, veto: snap }
  const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init) return Response.json(first)
    const command: VetoCommand = JSON.parse(String(init.body))
    expect(command).toMatchObject({ runId: snap.run?.runId, revision })
    if (command.op === 'act') {
      const step = vetoStep(
        snap,
        { ...command.choice, order: snap.run!.actions.length },
        { isAdmin: true, teamId: null }
      )
      if ('error' in step) throw new Error(step.error)
      snap = setActions(snap, [...snap.run!.actions, ...step.rows])
    } else if (command.op === 'undo') {
      snap = setActions(snap, snap.run!.actions.slice(0, -1))
    }
    revision++
    return Response.json({ revision, veto: snap })
  })
  vi.stubGlobal('fetch', fetch)

  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    initial: first,
    isAdmin: true,
    showLockedLineup: true,
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })

  const order = page.getByRole('list', { name: /^Decider/ })
  await expect.element(order.getByText('Side for decider', { exact: true })).toBeVisible()
  await expect.element(order.getByRole('listitem').last()).toBeVisible()
  // The Discord bot links to /matches/<id>#veto.
  expect(document.getElementById('veto')?.getAttribute('aria-labelledby')).toBe('vp-title')

  const unchosen = page.getByRole('button', { name: 'Choose a map to ban' })
  await expect.element(unchosen).toHaveAttribute('aria-disabled', 'true')
  await page.getByRole('button', { name: 'Haven', exact: true }).click()
  const ban = page.getByRole('button', { name: 'Ban Haven' })
  await ban.click()
  const confirmBan = page.getByRole('button', { name: 'Confirm Haven ban' })
  await expect.element(confirmBan).toHaveFocus()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect.element(ban).toHaveFocus()
  expect(fetch).not.toHaveBeenCalled()

  await ban.click()
  await confirmBan.click()
  await page.getByRole('button', { name: 'Defense', exact: true }).click()
  const confirmDefense = page.getByRole('button', { name: 'Start on Defense' })
  await expect.element(confirmDefense).toHaveFocus()
  await confirmDefense.click()
  await expect.element(page.getByRole('heading', { name: 'Maps locked' })).toBeVisible()
  const lineup = page.getByRole('list', { name: 'Locked map lineup' })
  await expect
    .element(lineup.getByRole('listitem'))
    .toMatchTextContent('Map 1 · Decider Lotus Alpha starts on Defense')
  await realtime.refresh()
  await expect.element(page.getByRole('heading', { name: 'Maps locked' })).toBeVisible()
  await expect.element(page.getByText('Veto order', { exact: true })).toBeVisible()
  await expect.element(order.getByText('Defense on Lotus', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Undo Defense for Alpha on Lotus' }).click()
  await expect.element(page.getByRole('button', { name: 'Defense', exact: true })).toBeVisible()
  await expect.element(lineup).not.toBeInTheDocument()
  expect(fetch).toHaveBeenCalledTimes(4)
  expect(refreshAll).toHaveBeenCalledTimes(2)
})

it('stays subscribed while the veto is unavailable and ignores an older snapshot', async () => {
  const available: VetoSnapshot = openSnap(['Haven', 'Lotus'])
  let next: VetoState = { revision: 2, veto: null }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(next))
  )

  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    initial: { revision: 1, veto: available },
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })

  const heading = page.getByRole('heading', { name: 'Map veto' })
  await expect.element(heading).toBeVisible()
  await realtime.refresh()
  await expect.element(heading).not.toBeInTheDocument()

  next = { revision: 1, veto: available }
  await realtime.refresh()
  await expect.element(heading).not.toBeInTheDocument()

  next = {
    revision: 3,
    veto: { ...available, run: { ...available.run!, runId: 'replacement-run' } },
  }
  await realtime.refresh()
  await expect.element(heading).toBeVisible()
})

it('refreshes viewer permissions when a stand-in change arrives with a ban', async () => {
  refreshAll.mockClear()
  const snap = openSnap(['Haven', 'Lotus', 'Bind'])
  const step = vetoStep(snap, { map: 'Haven', order: 0 }, { isAdmin: true, teamId: null })
  if ('error' in step) throw new Error(step.error)
  const next: VetoState = {
    revision: 3,
    veto: { ...setActions(snap, step.rows), prep: { ...snap.prep, standIns: { a: 'player' } } },
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(next))
  )
  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    initial: { revision: 1, veto: snap },
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })

  await expect.element(page.getByRole('heading', { name: 'Map veto' })).toBeVisible()
  await realtime.refresh()
  expect(refreshAll).toHaveBeenCalledOnce()
})

it('turns the selected map action into an in-place confirmation', async () => {
  await page.viewport(375, 667)
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ message: 'Try again.' }, { status: 500 })
  )
  vi.stubGlobal('fetch', fetch)
  await render(VetoPanel, {
    variant: 'demo',
    transport: { url: '/api/matches/demo/veto' },
    initial: {
      revision: 1,
      veto: openSnap(['Ascent', 'Bind', 'Lotus']),
    },
    isAdmin: true,
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })

  // Untouched board: the hero is labelled a preview, no tile reads as chosen, the order is folded
  const prompt = page.getByRole('heading', { name: 'Ban a map', exact: true })
  await expect.element(prompt).toBeVisible()
  await expect.element(page.getByRole('heading', { name: 'Ascent' })).not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Ascent', exact: true }))
    .toHaveAttribute('aria-pressed', 'false')
  const order = page.getByText('Ban map').first()
  await expect.element(order).not.toBeVisible()
  await page.getByText('Veto order', { exact: true }).click()
  await expect.element(order).toBeVisible()

  await page.getByRole('button', { name: 'Ascent', exact: true }).click()
  await expect.element(prompt).not.toBeInTheDocument()
  await userEvent.keyboard('{ArrowRight}')
  await expect.element(page.getByRole('button', { name: 'Bind', exact: true })).toHaveFocus()
  await expect.element(page.getByText('Viewing Bind', { exact: true })).toBeInTheDocument()
  await userEvent.tab()
  const ban = page.getByRole('button', { name: 'Ban Bind' })
  await expect.element(ban).toHaveFocus()
  const lastMap = page.getByRole('button', { name: 'Lotus', exact: true }).element()
  const preview = page.getByRole('heading', { name: 'Bind', exact: true }).element()
  expect(lastMap.getBoundingClientRect().bottom).toBeLessThan(preview.getBoundingClientRect().top)
  expect(ban.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight)
  const actionButton = document.activeElement
  await userEvent.keyboard('{Enter}')
  const confirm = page.getByRole('button', { name: 'Confirm Bind ban' })
  await expect.element(confirm).toHaveFocus()
  expect(document.activeElement).toBe(actionButton)
  expect(fetch).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  await expect.element(ban).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Enter}')
  await expect.element(page.getByRole('alert')).toMatchTextContent('Try again.')
  expect(fetch.mock.calls.filter(([, init]) => init)).toHaveLength(1)

  await userEvent.keyboard('{Escape}')
  fetch.mockClear()
  await ban.dblClick()
  await expect.element(page.getByRole('alert')).toMatchTextContent('Try again.')
  expect(fetch.mock.calls.filter(([, init]) => init)).toHaveLength(1)
})

it('adopts a newer season pool and ignores a different pool at the same revision', async () => {
  refreshAll.mockClear()
  const empty: VetoSnapshot = {
    bestOf: 1,
    pool: [],
    notice: 'The season has no map pool yet.',
    prep: { ready: [], standIns: {}, coinWinnerId: null },
    run: null,
  }
  let next: VetoState = { revision: 4, veto: empty }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(next))
  )
  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    initial: next,
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })
  await expect.element(page.getByText('The season has no map pool yet.')).toBeVisible()
  await realtime.refresh()
  expect(refreshAll).not.toHaveBeenCalled()
  const available = { ...empty, pool: ['Lotus'], notice: null }
  next = { revision: 4, veto: available }
  await realtime.refresh()
  await expect.element(page.getByText('The season has no map pool yet.')).toBeVisible()
  expect(refreshAll).not.toHaveBeenCalled()
  next = { revision: 5, veto: available }
  await realtime.refresh()
  await expect.element(page.getByText('The season has no map pool yet.')).not.toBeInTheDocument()
  await expect.element(page.getByText(/Ready check: the coin flip/)).toBeVisible()
  expect(refreshAll).toHaveBeenCalledOnce()
})

it('loads a newer revision after a rejected ready command', async () => {
  const ready: VetoSnapshot = {
    bestOf: 1,
    pool: ['Lotus'],
    notice: null,
    prep: { ready: [], standIns: {}, coinWinnerId: null },
    run: null,
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) =>
      init
        ? Response.json({ message: 'Pool changed.' }, { status: 409 })
        : Response.json({ revision: 5, veto: { ...ready, pool: [], notice: 'Pool unavailable.' } })
    )
  )
  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    initial: { revision: 4, veto: ready },
    teamId: 'a',
    captainTeamId: 'a',
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
  })
  await page.getByRole('button', { name: 'Ready up' }).click()
  await expect.element(page.getByText('Pool unavailable.')).toBeVisible()
})

it('picks a stand-in captain from the styled dropdown and reverts a refused change', async () => {
  await import('../../routes/layout.css')
  await page.viewport(1280, 900)
  let snap: VetoSnapshot = { ...openSnap(['Haven', 'Lotus']), run: null }
  let revision = 1
  let refuse = true
  const sent: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.body) {
        const command = JSON.parse(String(init.body))
        sent.push(command)
        if (refuse) return Response.json({ message: 'Not allowed.' }, { status: 403 })
        revision += 1
        snap = { ...snap, prep: { ...snap.prep, standIns: { a: command.profileId } } }
      }
      return Response.json({ revision, veto: snap })
    })
  )
  await render(VetoPanel, {
    transport: { url: '/api/matches/match/veto', channel: 'veto:match' },
    teams: [
      { id: 'a', name: 'Alpha', logo: null, tag: null },
      { id: 'b', name: 'Bravo', logo: null, tag: null },
    ],
    initial: { revision, veto: snap },
    teamId: 'a',
    captainTeamId: 'a',
    rosters: { a: [{ id: 'p1', name: 'Ash' }] },
    isAdmin: false,
    art: {},
  })
  const trigger = page.getByRole('button', { name: /^Stand-in captain for Alpha this match/ })
  await trigger.click()
  const list = page.getByRole('listbox')
  await expect.element(list).toBeVisible()
  // The list opens right under its button, whatever box the panel sits in.
  const gap =
    list.element().closest('.select-dropdown')!.getBoundingClientRect().top -
    trigger.element().getBoundingClientRect().bottom
  expect(Math.abs(gap)).toBeLessThan(4)
  await page.getByRole('option', { name: 'Ash' }).click()
  await expect.element(page.getByText('Not allowed.')).toBeVisible()
  await expect.element(trigger).toHaveAccessibleName(/: None$/)

  refuse = false
  await trigger.click()
  await page.getByRole('option', { name: 'Ash' }).click()
  await expect.element(trigger).toHaveAccessibleName(/: Ash$/)
  expect(sent.at(-1)).toMatchObject({ op: 'standin', teamId: 'a', profileId: 'p1' })
})
