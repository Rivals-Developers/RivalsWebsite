import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { loadPublishedContent } from '#lib/server/content/site-content.ts'
import { hasPublishedArticles } from '#lib/server/articles/index.ts'
import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'

export type NavVisibility = {
  activeSeasonKind: 'rivals' | 'external'
  signupsOpen: boolean
  /** The signup season's calculator_opens_at has passed. */
  calculatorOpen: boolean
  hasActivePickem: boolean
  rulebookPublished: boolean
  faqPublished: boolean
  /** At least one article is published. */
  articlesPublished: boolean
}

/** Pages that can drop out of the header. Everything else in the nav is always shown. */
export type GatedNavPage =
  'hall-of-fame' | 'team-balance' | 'rulebook' | 'faq' | 'signup' | 'articles'

/** The database reads behind the header. Every page view needs them, and they rarely change. */
async function readNavData() {
  const [{ data: activeSeason, error: seasonError }, signupSeason, published] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select('id, kind, pickem_events (status)')
      .eq('is_active', true)
      .maybeSingle(),
    // A season can take signups while another event is active, in which case the
    // Signup tab stays visible even during an external event.
    loadSignupSeason(),
    loadPublishedContent(),
  ])
  return { activeSeason, signupSeason, published, failed: Boolean(seasonError) }
}

const NAV_KEY = 'nav'
// Holds the promise, so page views that arrive together share one read.
const navCache = new TtlCache<ReturnType<typeof readNavData>>({ ttlMs: 30_000, maxEntries: 1 })

/**
 * Forget the cached header state. Call after saving anything it shows: a
 * season, a pick'em, or the rulebook/FAQ. Other server instances catch up when
 * their copy expires.
 */
export function invalidateNavVisibility(): void {
  navCache.clear()
}

async function loadNavData() {
  const cached = navCache.get(NAV_KEY)
  if (cached) return cached

  const reading = readNavData()
  navCache.set(NAV_KEY, reading)
  // A failed read must not hide tabs for the next 30 seconds.
  const forget = () => {
    if (navCache.get(NAV_KEY) === reading) navCache.delete(NAV_KEY)
  }
  reading.then((data) => data.failed && forget(), forget)
  return reading
}

/** The season state the header uses to decide which tabs to show. */
export async function loadNavVisibility(): Promise<NavVisibility> {
  // Articles keep their own cache, cleared when one is published.
  const [{ activeSeason, signupSeason, published }, articlesPublished] = await Promise.all([
    loadNavData(),
    hasPublishedArticles(),
  ])

  // External events reuse the match/stats/standings infrastructure but host
  // their rulebook / signup / FAQ elsewhere, so the Rivals-only nav tabs are
  // hidden while an external event is the active season.
  const activeSeasonKind = activeSeason?.kind === 'external' ? 'external' : 'rivals'

  const signupsOpen = Boolean(signupSeason)
  // The calculator builds rosters for the signup season, so it follows that
  // season's open time rather than which season is active. Checked against the
  // clock on every call, so a scheduled opening is never late.
  const calculatorOpen = isCalculatorOpen(signupSeason)

  // A season can run a bracket and weekly matchups; either one being live shows the tab.
  const pickemEvents = (
    Array.isArray(activeSeason?.pickem_events)
      ? activeSeason.pickem_events
      : activeSeason?.pickem_events
        ? [activeSeason.pickem_events]
        : []
  ) as Array<{ status: string | null }>
  const hasActivePickem = pickemEvents.some((e) => e.status && e.status !== 'draft')

  return {
    activeSeasonKind,
    signupsOpen,
    calculatorOpen,
    hasActivePickem,
    rulebookPublished: published.rulebook,
    faqPublished: published.faq,
    articlesPublished,
  }
}

/** Mirrors the header's nav list in Header.svelte — keep the two in sync. */
export function isNavPageVisible(page: GatedNavPage, vis: NavVisibility): boolean {
  const external = vis.activeSeasonKind === 'external'
  switch (page) {
    case 'hall-of-fame':
      return true
    case 'team-balance':
      return vis.calculatorOpen
    case 'rulebook':
      return !external && vis.rulebookPublished
    case 'faq':
      return !external && vis.faqPublished
    case 'signup':
      return !external || vis.signupsOpen
    case 'articles':
      return vis.articlesPublished
  }
}

/** 404 a page that isn't in the header, unless the viewer is an admin. */
export async function requireNavPage(locals: App.Locals, page: GatedNavPage): Promise<void> {
  if (locals.user?.role === 'admin') return
  if (!isNavPageVisible(page, await loadNavVisibility())) throw error(404, 'Not found')
}
