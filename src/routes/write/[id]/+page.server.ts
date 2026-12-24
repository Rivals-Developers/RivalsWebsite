import { error, redirect } from '@sveltejs/kit'
import { requireWriter } from '#lib/server/auth/profile.ts'
import {
  canEditArticle,
  loadArticleAuthorOptions,
  loadArticleById,
} from '#lib/server/articles/index.ts'
import type { PageServerLoad } from './$types'

/** `/write/new` opens an empty editor; the first save creates the article. */
export const load: PageServerLoad = async ({ locals, params }) => {
  if (!locals.user) throw redirect(303, `/auth/login?returnTo=/write/${params.id}`)
  const writer = await requireWriter(locals.user)

  const isAdmin = writer.role === 'admin'
  /** What the editor needs besides the article. Only admins can change the author. */
  const context = async () => ({
    isAdmin,
    viewerProfileId: writer.id as string,
    authors: isAdmin ? await loadArticleAuthorOptions() : [],
  })

  if (params.id === 'new') return { article: null, ...(await context()) }

  const article = await loadArticleById(params.id)
  if (!article) throw error(404, 'Article not found')
  if (!canEditArticle(writer, article)) throw error(403, 'You can only edit your own articles')
  return { article, ...(await context()) }
}
