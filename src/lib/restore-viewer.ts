import { invalidate, refreshAll } from '$app/navigation'
import { VIEWER_HINT_COOKIE } from '#lib/viewer-hint.ts'

export const VIEWER_DEPENDENCY = 'app:viewer'

function readHint(): string | undefined {
  return document.cookie
    .split('; ')
    .find((part) => part.startsWith(`${VIEWER_HINT_COOKIE}=`))
    ?.slice(VIEWER_HINT_COOKIE.length + 1)
}

function writeHint(value: '0' | '1') {
  document.cookie = `${VIEWER_HINT_COOKIE}=${value}; path=/; max-age=2592000; samesite=lax`
}

/**
 * The CDN stores only signed-out pages (src/lib/server/edge-cache.ts), so a signed-in visitor can
 * be handed one. Load their own data over it. Call once after hydration.
 *
 * Uses `invalidate('app:viewer')` so only the root layout and pages that actually vary per viewer
 * re-run; admins still trigger a full refresh so admin-only controls appear on shared pages.
 */
export async function restoreViewer(hasUser: () => boolean, isAdmin: () => boolean = () => false) {
  try {
    if (hasUser()) return
    const hint = readHint()
    if (hint === '0') return
    if (hint === undefined) {
      // A first visit, or a login from before the hint existed.
      const response = await fetch('/api/session')
      if (!response.ok) return
      const { signedIn } = (await response.json()) as { signedIn: boolean }
      writeHint(signedIn ? '1' : '0')
      if (!signedIn) return
    }
    await invalidate(VIEWER_DEPENDENCY)
    if (hasUser()) {
      if (isAdmin()) await refreshAll()
      return
    }
    // The session ended, or the refresh failed. Only the server knows which.
    const response = await fetch('/api/session')
    if (response.ok && !((await response.json()) as { signedIn: boolean }).signedIn) writeHint('0')
  } catch {
    // Offline or failing: the signed-out page still works, and the next visit tries again.
  } finally {
    // Set in app.html to keep the Sign in button hidden until now.
    delete document.documentElement.dataset.viewer
  }
}
