import { TtlCache } from '#lib/server/cache.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type AuthUser = { sub: string; role?: string; profileId?: string | null } | null | undefined

/**
 * A login keeps its profile id for good, and the layout and most pages each ask
 * for it. "No profile" is never stored, as signing in may be creating one.
 */
const viewerIdCache = new TtlCache<string | null>({ ttlMs: 60_000, maxEntries: 2000 })

/**
 * Resolve the signed-in viewer's profile id, or null when signed out.
 *
 * Unlike `requireProfile`, this never throws — public pages use it to decide
 * whether to show author-only controls.
 */
export async function getViewerProfileId(user: AuthUser): Promise<string | null> {
  if (!user?.sub) return null
  if (user.profileId) return user.profileId

  const { sub } = user
  return viewerIdCache.wrap(
    sub,
    async () => {
      const { data } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('auth0_sub', sub)
        .maybeSingle()
      return data?.id ?? null
    },
    (id) => id !== null
  )
}
