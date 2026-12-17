import { page } from 'vitest/browser'
import { describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { parseCentralDateTime } from '$lib/central-time'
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

  it('replaces day, map count, and start-time inputs with map picker + calendar ghost placement', async () => {
    const { board, post } = makeBoard()
    const onPosted = vi.fn()
    const { container } = render(QuickPost, { b: board, now, onPosted })

    // Old inputs are gone.
    expect(container.querySelector('select')).toBeNull()
    expect(container.querySelector('[aria-label="Maps to play"]')).toBeNull()
    expect(container.querySelector('[aria-label="Start times, Central"]')).toBeNull()

    // Pick 1 concrete map + 1 wildcard = 2-hour block.
    await page.getByRole('button', { name: 'Haven', exact: true }).click()
    await page.getByRole('button', { name: /Any map/ }).click()
    await expect.element(page.getByText('2 maps (2h)')).toBeVisible()

    // Hovering Thu Dec 17 at 7 PM renders the ghost block before placement.
    const cell = page.getByRole('button', {
      name: /Place 2-map block \(Haven · Any|Place 2-map block \(Haven \+ 1 any.*Thu, Dec 17, 7–9 PM CT/,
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

  it('supports multiple wildcards and removing a placed block before submitting', async () => {
    const { board, post } = makeBoard()
    const onPosted = vi.fn()
    const { container } = render(QuickPost, { b: board, now, onPosted })

    // Pick 2 wildcards ("Any map ×2") -> 2-hour any-map block.
    const anyBtn = page.getByRole('button', { name: /^Any map/ })
    await anyBtn.click()
    await anyBtn.click()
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
