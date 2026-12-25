import type { LayoutServerLoad } from './$types'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { countUnread } from '#lib/server/notifications/index.ts'
import { getAdminQueue } from '#lib/server/admin/pending-counts.ts'
import { loadNavVisibility } from '#lib/server/nav-visibility.ts'

export const load: LayoutServerLoad = async ({ locals }) => {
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
  ] = await Promise.all([loadNavVisibility(), getViewerProfileId(locals.user)])

  // Seed the header bell so the unread count is correct on first paint.
  const [unreadNotifications, adminQueue] = await Promise.all([
    viewerProfileId ? countUnread(viewerProfileId) : 0,
    viewerProfileId && locals.user?.role === 'admin' ? getAdminQueue() : [],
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
  }
}
