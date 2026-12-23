import type { AdminTabId } from './types'

/*
 * Which tab and season the dashboard opens on. The browser mirrors both into
 * cookies so the server can render the right view straight away, instead of
 * rendering the default and swapping it after hydration.
 */

export const ADMIN_TAB_COOKIE = 'admin_tab'
export const ADMIN_SEASON_COOKIE = 'admin_season'

/** Season picker value for rows filed under no season. */
export const NO_SEASON = '__none__'
/** Cookie spelling of the picker's "All seasons" option, whose value is empty. */
const ALL_SEASONS_COOKIE = 'all'

export const ADMIN_TAB_IDS: readonly AdminTabId[] = [
  'users',
  'teams',
  'matches',
  'seasons',
  'pickems',
  'accolades',
  'hall-of-fame',
  'moderation',
  'signups',
]

export function isAdminTab(value: string | null | undefined): value is AdminTabId {
  return ADMIN_TAB_IDS.includes(value as AdminTabId)
}

/** Tabs with a player picker or list, which need every user loaded. */
export function tabNeedsUsers(tab: AdminTabId): boolean {
  return tab === 'users' || tab === 'teams' || tab === 'seasons' || tab === 'hall-of-fame'
}

/** The tab to open: a `?tab=` link wins over the remembered one. */
export function resolveAdminTab(
  params: URLSearchParams,
  cookie: string | null | undefined
): AdminTabId {
  const linked = params.get('tab')
  if (isAdminTab(linked)) return linked
  return isAdminTab(cookie) ? cookie : 'matches'
}

/**
 * The season filter to open with: '' for all, `NO_SEASON`, or a season id.
 * Links to one match or team open on the active season, where it usually is;
 * so does a remembered season that no longer exists.
 */
export function resolveAdminSeason(
  params: URLSearchParams,
  cookie: string | null | undefined,
  seasons: ReadonlyArray<{ id: string; is_active: boolean | null }>
): string {
  const active = seasons.find((season) => season.is_active)?.id ?? ''
  if (params.has('match') || params.has('team')) return active
  if (cookie === ALL_SEASONS_COOKIE) return ''
  if (cookie === NO_SEASON || seasons.some((season) => season.id === cookie)) return cookie!
  return active
}

function setAdminCookie(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/admin; max-age=31536000; samesite=lax`
}

/** Browser only. */
export function setAdminTabCookie(tab: AdminTabId) {
  setAdminCookie(ADMIN_TAB_COOKIE, tab)
}

/** Browser only. */
export function setAdminSeasonCookie(seasonId: string) {
  setAdminCookie(ADMIN_SEASON_COOKIE, seasonId || ALL_SEASONS_COOKIE)
}
