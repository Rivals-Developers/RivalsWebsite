import { page, userEvent } from 'vitest/browser'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { parseCentralDateTime } from '#lib/central-time.ts'
import ScrimBoard from './ScrimBoard.svelte'
import type { Board } from './board.svelte'

function makeBoard(): Board {
  const start = parseCentralDateTime('2099-12-17T19:00')!
  const end = parseCentralDateTime('2099-12-17T21:00')!
  const otherRequest = {
    id: 'req-1',
    team: { id: 'team-b', name: 'Bravo', tag: 'BRV', logo_url: null },
    window_start: start,
    window_end: end,
    map_count: 2,
    maps: ['Haven'],
    note: '',
    time_crunch: '',
    status: 'open' as const,
    offers: [],
    booked: null,
  }
  return {
    board: {
      me: { id: 'team-a', name: 'Alpha', tag: 'ALP', logo_url: null },
      requests: [otherRequest],
      sent: [],
      error: null,
      pending: null,
      draftsBlocked: false,
    },
    offerDrafts: new Map(),
    persistOfferDrafts: vi.fn(),
    mine: [],
    bookings: [],
    open: [otherRequest],
    canPost: true,
    post: vi.fn().mockResolvedValue(true),
    sendOffer: vi.fn(),
    accept: vi.fn(),
    decline: vi.fn(),
    undoDecline: vi.fn(),
    withdrawOffer: vi.fn(),
    withdraw: vi.fn(),
    cancel: vi.fn(),
    sync: vi.fn(),
  } as unknown as Board
}

describe('ScrimBoard view separation', () => {
  it('keeps Looking for a scrim and Post your time as two separate non-merging views', async () => {
    const { container } = await render(ScrimBoard, { b: makeBoard(), art: {} })

    const browseTab = page.getByRole('tab', { name: /Looking for a scrim/ })
    const postTab = page.getByRole('tab', { name: /Post your time/ })

    // Default view: Looking for a scrim only (no composer mounted).
    await expect.element(browseTab).toHaveAttribute('aria-selected', 'true')
    await expect.element(postTab).toHaveAttribute('aria-selected', 'false')
    expect(container.querySelector('aside[aria-label="Filters"]')).not.toBeNull()
    expect(container.querySelector('#scrim-desk')).toBeNull()
    expect(container.querySelector('form[aria-label="Post your free times"]')).toBeNull()

    // Switch to Post your time: composer only (no filters, card list, or desk).
    await postTab.click()
    await expect.element(postTab).toHaveAttribute('aria-selected', 'true')
    await expect.element(browseTab).toHaveAttribute('aria-selected', 'false')
    expect(container.querySelector('form[aria-label="Post your free times"]')).not.toBeNull()
    expect(container.querySelector('aside[aria-label="Filters"]')).toBeNull()
    expect(container.querySelector('#scrim-desk')).toBeNull()

    // Switch back to Looking for a scrim: composer unmounts again.
    await browseTab.click()
    await expect.element(browseTab).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('form[aria-label="Post your free times"]')).toBeNull()
    expect(container.querySelector('aside[aria-label="Filters"]')).not.toBeNull()
  })

  it('keeps search in view on a phone and opens the other filters from one button', async () => {
    await page.viewport(390, 800)
    await render(ScrimBoard, { b: makeBoard(), art: {} })
    const live = page.getByRole('checkbox', { name: 'Happening now' })

    await expect.element(page.getByRole('searchbox', { name: 'Search' })).toBeVisible()
    await expect.element(live).not.toBeInTheDocument()

    await page.getByRole('button', { name: 'Filters', exact: true }).click()
    await live.click()
    await expect.element(page.getByRole('button', { name: 'Filters · 1 on' })).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Reset filters' })).toBeVisible()
  })

  it('shows offers and bookings in their own My scrims tab, not beside the board', async () => {
    const { container } = await render(ScrimBoard, { b: makeBoard(), art: {} })
    const mineTab = page.getByRole('tab', { name: /My scrims/ })

    await mineTab.click()
    await expect.element(mineTab).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('#scrim-desk')).not.toBeNull()
    expect(container.querySelector('#scrim-inbox')).not.toBeNull()
    expect(container.querySelector('aside[aria-label="Filters"]')).toBeNull()
    expect(container.querySelector('form[aria-label="Post your free times"]')).toBeNull()

    // Arrow keys move between all three tabs.
    await userEvent.keyboard('{ArrowRight}')
    await expect
      .element(page.getByRole('tab', { name: /Looking for a scrim/ }))
      .toHaveAttribute('aria-selected', 'true')
  })
})

it.each([2, 1])('sends one offer for %i consecutive hours', async (hours) => {
  const b = makeBoard()
  b.sendOffer = vi.fn().mockResolvedValue('sent')
  await render(ScrimBoard, { b, art: {} })
  await expect.element(page.getByText('Choose your time (CT)')).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: '2 hours' }))
    .toHaveAttribute('aria-pressed', 'true')
  if (hours === 1) await page.getByRole('button', { name: '1 hour', exact: true }).click()
  await page.getByRole('button', { name: `Review offer · 7:00 PM–${7 + hours}:00 PM` }).click()
  await page.getByRole('button', { name: 'Send offer' }).click()
  expect(b.sendOffer).toHaveBeenCalledExactlyOnceWith('req-1', b.open[0].window_start, '', hours)
})

it('updates the offer when a later start leaves just one hour', async () => {
  const b = makeBoard()
  b.sendOffer = vi.fn().mockResolvedValue('sent')
  await render(ScrimBoard, { b, art: {} })
  await page.getByRole('button', { name: '8 PM', exact: true }).click()
  await expect.element(page.getByText('1 hour · ends at 9:00 PM')).toBeVisible()
  await page.getByRole('button', { name: 'Review offer · 8:00 PM–9:00 PM' }).click()
  await page.getByRole('button', { name: 'Send offer' }).click()
  expect(b.sendOffer).toHaveBeenCalledExactlyOnceWith(
    'req-1',
    parseCentralDateTime('2099-12-17T20:00'),
    '',
    1
  )
})

it('offers a quarter-hour start, kept when switching hours only if it still fits', async () => {
  const b = makeBoard()
  b.sendOffer = vi.fn().mockResolvedValue('sent')
  await render(ScrimBoard, { b, art: {} })
  await page.getByRole('button', { name: '7:15 PM', exact: true }).click()
  await expect.element(page.getByText('1 hour · ends at 8:15 PM')).toBeVisible()
  // 8:15 would run past the 9 PM end, so the hour falls back to 8:00.
  await page.getByRole('button', { name: '8 PM', exact: true }).click()
  await expect.element(page.getByText('1 hour · ends at 9:00 PM')).toBeVisible()
  await page.getByRole('button', { name: '7 PM', exact: true }).click()
  await page.getByRole('button', { name: '7:45 PM', exact: true }).click()
  await page.getByRole('button', { name: 'Review offer · 7:45 PM–8:45 PM' }).click()
  await page.getByRole('button', { name: 'Send offer' }).click()
  expect(b.sendOffer).toHaveBeenCalledExactlyOnceWith(
    'req-1',
    parseCentralDateTime('2099-12-17T19:45'),
    '',
    1
  )
})

describe('ScrimBoard incoming offers empty state', () => {
  it('says there are no offers yet and links to posting and browsing', async () => {
    await render(ScrimBoard, { b: makeBoard(), art: {} })

    await page.getByRole('tab', { name: /My scrims/ }).click()
    await expect.element(page.getByText('No offers yet')).toBeVisible()

    await page.getByRole('button', { name: 'Post your time' }).click()
    await expect
      .element(page.getByRole('tab', { name: /Post your time/ }))
      .toHaveAttribute('aria-selected', 'true')

    await page.getByRole('tab', { name: /My scrims/ }).click()
    await page.getByRole('button', { name: 'Browse windows' }).click()
    await expect
      .element(page.getByRole('tab', { name: /Looking for a scrim/ }))
      .toHaveAttribute('aria-selected', 'true')
  })
})

/** The default board, with req-1's window moved to start/end minutes from now. */
function boardAt(startMin: number, endMin: number) {
  const b = makeBoard()
  const r = b.open[0]
  r.window_start = new Date(Date.now() + startMin * 60_000)
  r.window_end = new Date(Date.now() + endMin * 60_000)
  return b
}

it('lets a captain re-pick once their offered time has passed', async () => {
  const b = boardAt(-60, 240)
  const r = b.open[0]
  const offer = {
    id: 'off-1',
    team: b.board.me,
    proposed_at: new Date(+r.window_start + 30 * 60_000),
    block_count: 2,
    note: '',
    status: 'pending' as const,
  }
  r.offers.push(offer)
  b.board.sent.push({ requestId: r.id, offer })
  await render(ScrimBoard, { b, art: {} })
  await expect.element(page.getByText(/Your offered start, .* CT, has passed/)).toBeVisible()
  await expect.element(page.getByText(/waiting/)).not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: /Withdraw and pick a new time/ }))
    .toBeVisible()
})

it('says a deep-linked request is gone when under an hour is left to book', async () => {
  history.replaceState(null, '', '?request=req-1')
  try {
    await render(ScrimBoard, { b: boardAt(-50, 40), art: {} })
    await expect.element(page.getByText(/no longer available to offer on/)).toBeVisible()
  } finally {
    history.replaceState(null, '', location.pathname)
  }
})

it('redraws the clock once a minute, not every second', async () => {
  vi.useFakeTimers({ now: parseCentralDateTime('2099-12-17T18:30')! })
  try {
    const { container } = await render(ScrimBoard, { b: makeBoard(), art: {} })
    expect(container.textContent).toContain('Starts in 30 min')

    const formatted = vi.spyOn(Date.prototype, 'toLocaleDateString')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(formatted).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_000)
    expect(container.textContent).toContain('Starts in 29 min')
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
})

it.each([false, true])(
  'shows my team’s scrims; buttons only if I manage them: %s',
  async (manage) => {
    const b = makeBoard()
    const other = b.open[0]!
    const at = other.window_start
    const from = { ...other.team, league: 'team-b' }
    const offer = (id: string, status: 'pending' | 'accepted') => ({
      id,
      team: from,
      proposed_at: at,
      note: '',
      status,
    })
    const mine = {
      ...other,
      id: 'req-2',
      team: b.board.me,
      manage,
      offers: [offer('o1', 'pending')],
    }
    const accepted = offer('o2', 'accepted')
    const booking = {
      ...mine,
      id: 'req-3',
      status: 'booked' as const,
      offers: [accepted],
      booked: { offer: accepted, thread: 'manual' as const, threadUrl: null },
    }
    Object.assign(b, { mine: [mine], bookings: [booking], open: [mine] })
    await render(ScrimBoard, { b, art: {} })
    await page.getByRole('tab', { name: /My scrims/ }).click()

    await expect
      .element(page.getByLabelText('Next scrim').getByText('Bravo', { exact: true }))
      .toBeVisible()
    await expect.element(page.getByText('Your requests (1 of 6)')).toBeVisible()
    for (const name of [
      'Book scrim with Bravo',
      'Decline Bravo',
      'Cancel scrim',
      /^Withdraw/,
      /^Edit/,
    ])
      expect(page.getByRole('button', { name }).elements()).toHaveLength(manage ? 1 : 0)
  }
)

it('shows every booked scrim as the same full card, soonest first', async () => {
  const b = makeBoard()
  const booking = (id: string, name: string, at: string) => {
    const proposed_at = parseCentralDateTime(at)!
    const team = { ...b.open[0]!.team, id, name, league: id }
    const accepted = { id: `o-${id}`, team, proposed_at, note: '', status: 'accepted' as const }
    return {
      ...b.open[0]!,
      id: `req-${id}`,
      team: b.board.me,
      manage: true,
      window_start: proposed_at,
      status: 'booked' as const,
      offers: [accepted],
      booked: { offer: accepted, thread: 'manual' as const, threadUrl: null },
    }
  }
  Object.assign(b, {
    bookings: [
      booking('team-c', 'Charlie', '2099-12-19T19:00'),
      booking('team-b', 'Bravo', '2099-12-18T19:00'),
    ],
  })
  const { container } = await render(ScrimBoard, { b, art: {} })
  await page.getByRole('tab', { name: /My scrims/ }).click()

  await expect.element(page.getByLabelText('Next scrim')).toMatchTextContent('Bravo')
  await expect.element(page.getByLabelText('Upcoming scrim')).toMatchTextContent('Charlie')
  const cards = [...container.querySelectorAll('.rc-hero')]
  expect(cards.map((c) => c.querySelector('.rc-team:last-child b')?.textContent)).toEqual([
    'Bravo',
    'Charlie',
  ])
  for (const card of cards) expect(card.querySelector('.rc-hero-cancel')).not.toBeNull()
  expect(container.textContent).not.toContain('Also booked')
})

it('links a request’s team name to its team page, but not a pickup side', async () => {
  const b = makeBoard()
  const request = b.open[0]!
  const open = [
    { ...request, team: { ...request.team, has_page: true } },
    { ...request, id: 'req-free', team: { ...request.team, id: 'p-free', name: 'Free Team' } },
  ]
  Object.assign(b, { open })
  b.board.requests = open
  await render(ScrimBoard, { b, art: {} })

  await expect
    .element(page.getByRole('link', { name: 'Bravo', exact: true }))
    .toHaveAttribute('href', '/teams/team-b')
  await expect.element(page.getByRole('heading', { name: 'Free Team' })).toBeVisible()
  await expect.element(page.getByRole('link', { name: 'Free Team' })).not.toBeInTheDocument()
})
