import { page } from 'vitest/browser'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { parseCentralDateTime } from '#lib/central-time.ts'
import QuickPost from './QuickPost.svelte'
import type { Board } from './board.svelte'

function makeBoard(overrides: Partial<Board> = {}) {
  const post = vi.fn().mockResolvedValue(true)
  const board = {
    board: {
      me: { id: 'team-a', name: 'Alpha', tag: 'ALP', logo_url: null },
      requests: [],
      sent: [],
      error: null,
      pending: null,
      draftsBlocked: false,
    },
    mine: [],
    bookings: [],
    open: [],
    canPost: true,
    post,
    ...overrides,
  } as unknown as Board
  return { board, post }
}

describe('QuickPost calendar composer', () => {
  const now = parseCentralDateTime('2026-12-16T16:30')! // Wed Dec 16, 4:30 PM CT

  it('sets the block length from the map count, not from how many maps are picked', async () => {
    const { board, post } = makeBoard()
    const onPosted = vi.fn()
    const { container } = await render(QuickPost, { b: board, now, onPosted })

    // Old inputs are gone.
    expect(container.querySelector('select')).toBeNull()
    expect(container.querySelector('[aria-label="Start times, Central"]')).toBeNull()

    // Two maps to play, with Haven named and the other open.
    await page.getByRole('button', { name: 'Haven', exact: true }).click()
    await page.getByRole('button', { name: 'One map more' }).click()
    await expect.element(page.getByText('2 maps (2h)')).toBeVisible()

    // Hovering Thu Dec 17 at 7 PM renders the ghost block before placement.
    const cell = page.getByRole('button', {
      name: /Place 2-map block \(Haven \+ 1 any\) on Thu, Dec 17, 7–9 PM CT/,
    })
    await cell.hover()

    const ghost = container.querySelector('.block-ghost')
    expect(ghost).not.toBeNull()
    expect(ghost?.textContent).toContain('7–9 PM')
    expect(ghost?.textContent).toContain('Haven + 1 any')

    // Click places the block on the calendar and enables submission.
    await cell.click()
    expect(container.querySelectorAll('.block-placed')).toHaveLength(1)

    await page.getByRole('button', { name: 'Post 1 window' }).click()

    expect(post).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith({
      start: parseCentralDateTime('2026-12-17T19:00')!,
      end: parseCentralDateTime('2026-12-17T21:00')!,
      map_count: 2,
      maps: ['Haven'],
      note: '',
      time_crunch: '',
    })
    expect(onPosted).toHaveBeenCalledWith(1)
  })

  it('starts a block at the chosen minutes, even in the hour already under way', async () => {
    const { board, post } = makeBoard()
    const { container } = await render(QuickPost, { b: board, now, onPosted: vi.fn() })

    await page.getByRole('button', { name: ':45', exact: true }).click()
    // It is 4:30 PM: 4:45 today is still ahead, though 4:00 isn't.
    await page
      .getByRole('button', { name: /Place 1-map block .* on Today .*, 4:45–5:45 PM/ })
      .click()
    expect(container.querySelector('.block-placed')?.textContent).toContain('4:45–5:45 PM')
    await page.getByRole('button', { name: 'Post 1 window' }).click()

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        start: parseCentralDateTime('2026-12-16T16:45')!,
        end: parseCentralDateTime('2026-12-16T17:45')!,
      })
    )
  })

  it('posts one map chosen from several picked maps', async () => {
    const { board, post } = makeBoard()
    await render(QuickPost, { b: board, now, onPosted: vi.fn() })

    for (const m of ['Haven', 'Bind', 'Split'])
      await page.getByRole('button', { name: m, exact: true }).click()
    await expect.element(page.getByText('1 map (1h)')).toBeVisible()

    await page
      .getByRole('button', {
        name: /Place 1-map block \(1 of Haven \/ Bind \/ Split\) on Thu, Dec 17, 7–8 PM CT/,
      })
      .click()
    await page.getByRole('button', { name: 'Post 1 window' }).click()

    expect(post).toHaveBeenCalledWith({
      start: parseCentralDateTime('2026-12-17T19:00')!,
      end: parseCentralDateTime('2026-12-17T20:00')!,
      map_count: 1,
      maps: ['Haven', 'Bind', 'Split'],
      note: '',
      time_crunch: '',
    })
  })

  it('places an any-map block and removes a placed block before submitting', async () => {
    const { board, post } = makeBoard()
    const onPosted = vi.fn()
    const { container } = await render(QuickPost, { b: board, now, onPosted })

    // No maps picked means any map; two maps to play makes a 2-hour block.
    await page.getByRole('button', { name: 'One map more' }).click()
    await expect.element(page.getByText('2 maps (2h)')).toBeVisible()

    // Place on Fri Dec 18 8–10 PM, then remove it via the block's remove button.
    const friCell = page.getByRole('button', {
      name: /Place 2-map block \(Any map ×2\) on Fri, Dec 18, 8–10 PM CT/,
    })
    await friCell.click()
    expect(container.querySelectorAll('.block-placed')).toHaveLength(1)

    await page.getByRole('button', { name: /Remove Fri Dec 18 8–10 PM block/ }).click()
    expect(container.querySelectorAll('.block-placed')).toHaveLength(0)

    // Place on Sat Dec 19 6–8 PM and submit.
    await page
      .getByRole('button', {
        name: /Place 2-map block \(Any map ×2\) on Sat, Dec 19, 6–8 PM CT/,
      })
      .click()
    await page.getByRole('button', { name: 'Post 1 window' }).click()

    expect(post).toHaveBeenCalledWith({
      start: parseCentralDateTime('2026-12-19T18:00')!,
      end: parseCentralDateTime('2026-12-19T20:00')!,
      map_count: 2,
      maps: [],
      note: '',
      time_crunch: '',
    })
  })
})
