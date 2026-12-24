import { redirect } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { loadSiteContent } from '#lib/server/content/site-content.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) {
    throw redirect(303, '/auth/login?returnTo=/admin/content')
  }
  await requireAdmin(locals.user)

  const [rulebook, faq] = await Promise.all([loadSiteContent('rulebook'), loadSiteContent('faq')])
  return { rulebook, faq }
}
