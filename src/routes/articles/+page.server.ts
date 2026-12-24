import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { loadPublishedArticles } from '#lib/server/articles/index.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  // Writers reach the page before anything is published, so they can see where it goes.
  if (locals.user?.role !== 'writer') await requireNavPage(locals, 'articles')
  return { articles: await loadPublishedArticles(100) }
}
