import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  readSeason: vi.fn(),
  loadSignupSeason: vi.fn(),
  loadPublishedContent: vi.fn(),
}))
vi.mock('#lib/supabase/admin.ts', () => {
  const query = { select: () => query, eq: () => query, maybeSingle: h.readSeason }
  return { supabaseAdmin: { from: () => query } }
})
vi.mock('#lib/server/articles/index.ts', () => ({ hasPublishedArticles: async () => true }))
vi.mock('#lib/server/content/site-content.ts', () => ({
  loadPublishedContent: h.loadPublishedContent,
}))
vi.mock('#lib/server/signups/season.ts', async (original) => ({
  ...(await original<typeof import('#lib/server/signups/season.ts')>()),
  loadSignupSeason: h.loadSignupSeason,
}))

import { invalidateNavVisibility, loadNavVisibility } from './nav-visibility'

const season = (status: string) => ({
  data: { id: 's5', kind: 'rivals', pickem_events: [{ status }] },
  error: null,
})

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-23T18:00:00Z') })
  vi.resetAllMocks()
  invalidateNavVisibility()
  h.readSeason.mockResolvedValue(season('draft'))
  h.loadSignupSeason.mockResolvedValue(null)
  h.loadPublishedContent.mockResolvedValue({ rulebook: true, faq: false })
})
afterEach(() => vi.useRealTimers())

describe('header visibility cache', () => {
  it('shares one read between page views that arrive together', async () => {
    const views = await Promise.all([loadNavVisibility(), loadNavVisibility(), loadNavVisibility()])
    expect(h.readSeason).toHaveBeenCalledTimes(1)
    expect(views[2]).toMatchObject({ rulebookPublished: true, faqPublished: false })
  })

  it('reads again after 30 seconds, or as soon as it is invalidated', async () => {
    await loadNavVisibility()
    h.readSeason.mockResolvedValue(season('open'))
    vi.advanceTimersByTime(29_000)
    expect((await loadNavVisibility()).hasActivePickem).toBe(false)
    vi.advanceTimersByTime(1_000)
    expect((await loadNavVisibility()).hasActivePickem).toBe(true)

    h.readSeason.mockResolvedValue(season('draft'))
    invalidateNavVisibility()
    expect((await loadNavVisibility()).hasActivePickem).toBe(false)
  })

  it('opens a scheduled calculator on time from a cached read', async () => {
    h.loadSignupSeason.mockResolvedValue({ id: 's5', calculator_opens_at: '2026-12-23T18:00:10Z' })
    expect((await loadNavVisibility()).calculatorOpen).toBe(false)
    vi.advanceTimersByTime(10_000)
    expect((await loadNavVisibility()).calculatorOpen).toBe(true)
    expect(h.readSeason).toHaveBeenCalledTimes(1)
  })

  it('does not keep a failed read', async () => {
    h.readSeason.mockResolvedValueOnce({ data: null, error: { message: 'down' } })
    expect((await loadNavVisibility()).hasActivePickem).toBe(false)
    h.loadSignupSeason.mockRejectedValueOnce(new Error('down'))
    await expect(loadNavVisibility()).rejects.toThrow('down')
    h.readSeason.mockResolvedValue(season('open'))
    expect((await loadNavVisibility()).hasActivePickem).toBe(true)
  })
})
