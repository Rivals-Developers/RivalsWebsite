import type { LayoutServerLoad } from './$types'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { countUnread } from '#lib/server/notifications/index.ts'
import { getAdminQueue } from '#lib/server/admin/pending-counts.ts'
import { getViewerTeam } from '#lib/server/teams/viewer-team.ts'
import { loadNavVisibility } from '#lib/server/nav-visibility.ts'

export const load: LayoutServerLoad = async ({ locals, depends }) => {
  depends('app:viewer')
  const viewer = getViewerProfileId(locals.user)
  const [
    {
      activeSeasonKind,
      signupsOpen,
      calculatorOpen,
      hasActivePickem,
      rulebookPublished,
      faqPublished,
      articlesPublished,
    },
    viewerProfileId,
    unreadNotifications,
    adminQueue,
    viewerTeam,
  ] = await Promise.all([
    loadNavVisibility(),
    viewer,
    // Seed the header bell so the unread count is correct on first paint.
    viewer.then((id) => (id ? countUnread(id) : 0)),
    viewer.then((id) => (id && locals.user?.role === 'admin' ? getAdminQueue() : [])),
    viewer.then((id) => (id ? getViewerTeam(id) : null)),
  ])

  return {
    user: locals.user,
    // /account redirects to the viewer's own player page once their Riot
    // account is linked; the header uses this to keep Account highlighted there.
    navProfileId: viewerProfileId,
    hasActivePickem,
    activeSeasonKind,
    signupsOpen,
    calculatorOpen,
    rulebookPublished,
    faqPublished,
    articlesPublished,
    unreadNotifications,
    adminQueue,
    viewerTeam,
  }
}
