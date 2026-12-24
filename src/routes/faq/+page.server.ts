import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { loadSiteContent } from '#lib/server/content/site-content.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  await requireNavPage(locals, 'faq')
  const { document } = await loadSiteContent('faq')
  return { faq: document }
}
