import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { loadPublishedArticles } from '#lib/server/articles/index.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  // Writers reach the page before anything is published, so they can see where it goes.
  if (locals.user?.role !== 'writer') await requireNavPage(locals, 'articles')
  const articles = await loadPublishedArticles(100)
  // A failed read also gives an empty list.
  if (articles.length === 0) locals.skipEdgeCache = true
  return { articles }
}
