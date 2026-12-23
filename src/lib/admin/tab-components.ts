import type { AdminTabId } from './types'

/*
 * Each tab is its own chunk, so opening the dashboard downloads one of them
 * instead of all nine. The page's universal load brings in the first tab,
 * which keeps it in the server-rendered HTML; the rest load when opened.
 */
const loaders = {
  users: () => import('$lib/components/admin/AdminUsersTab.svelte'),
  teams: () => import('$lib/components/admin/AdminTeamsTab.svelte'),
  matches: () => import('$lib/components/admin/AdminMatchesTab.svelte'),
  seasons: () => import('$lib/components/admin/AdminSeasonsTab.svelte'),
  pickems: () => import('$lib/components/admin/AdminPickemsTab.svelte'),
  accolades: () => import('$lib/components/admin/AdminAccoladesTab.svelte'),
  'hall-of-fame': () => import('$lib/components/admin/AdminHallOfFameTab.svelte'),
  moderation: () => import('$lib/components/admin/AdminModerationTab.svelte'),
  signups: () => import('$lib/components/admin/AdminSignupsTab.svelte'),
} satisfies Record<AdminTabId, () => Promise<{ default: unknown }>>

/** The tab components loaded so far. */
export type AdminTabComponents = {
  [K in AdminTabId]?: Awaited<ReturnType<(typeof loaders)[K]>>['default']
}

export async function loadAdminTabComponent(tab: AdminTabId): Promise<AdminTabComponents> {
  return { [tab]: (await loaders[tab]()).default }
}
