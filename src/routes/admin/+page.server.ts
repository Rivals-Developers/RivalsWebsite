import { redirect } from '@sveltejs/kit'

import type { PageServerLoad } from './$types'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { getAdminPendingCounts } from '#lib/server/admin/pending-counts.ts'
import { listAdminUsers } from '#lib/server/admin/users.ts'
import {
  getAdminTabCounts,
  listAdminMatches,
  listAdminSeasons,
  listAdminTeams,
  listSeasonTeams,
  loadPickemTab,
} from '#lib/server/admin/dashboard.ts'
import {
  ADMIN_SEASON_COOKIE,
  ADMIN_TAB_COOKIE,
  resolveAdminSeason,
  resolveAdminTab,
  tabNeedsUsers,
} from '#lib/admin/view.ts'

/** One failed list leaves its tab empty rather than taking the dashboard down. */
async function orElse<T, F>(label: string, load: Promise<T>, fallback: F): Promise<T | F> {
  try {
    return await load
  } catch (err) {
    console.error(`Admin dashboard: ${label} failed to load:`, err)
    return fallback
  }
}

export const load: PageServerLoad = async ({ locals, url, cookies }) => {
  if (!locals.user) {
    throw redirect(303, '/auth/login?returnTo=/admin')
  }

  const [, seasons] = await Promise.all([
    requireAdmin(locals.user),
    orElse('seasons', listAdminSeasons(), []),
  ])

  const tab = resolveAdminTab(url.searchParams, cookies.get(ADMIN_TAB_COOKIE))
  const seasonId = resolveAdminSeason(url.searchParams, cookies.get(ADMIN_SEASON_COOKIE), seasons)

  // Everything here is independent, so it runs at once. Lists only some tabs
  // use are null unless the opening tab needs them; the page fetches them when
  // such a tab is opened.
  const [teams, seasonTeams, matches, users, pickemTab, tabCounts, pendingCounts] =
    await Promise.all([
      orElse('teams', listAdminTeams(seasonId), []),
      orElse('season teams', listSeasonTeams(), []),
      orElse('matches', listAdminMatches(seasonId), []),
      tabNeedsUsers(tab) ? orElse('users', listAdminUsers(), null) : null,
      tab === 'pickems' ? orElse('pick’ems', loadPickemTab(), null) : null,
      getAdminTabCounts(),
      getAdminPendingCounts(),
    ])

  return {
    tab,
    seasonId,
    seasons,
    approvedTeams: teams.filter((team) => team.approval_status === 'approved'),
    seasonTeams,
    matches,
    users,
    pickemTab,
    tabCounts,
    pendingCounts,
  }
}
