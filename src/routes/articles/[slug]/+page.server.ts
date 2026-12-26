import { error } from '@sveltejs/kit'
import { canEditArticle, loadArticleBySlug } from '#lib/server/articles/index.ts'
import { loadCommentThread, loadViewerThread } from '#lib/server/comments/index.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { contentPlainText } from '#lib/content/format.ts'
import { joinDescription, type PageMeta } from '#lib/meta.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals, params, depends }) => {
  depends('app:viewer')
  const article = await loadArticleBySlug(params.slug)
  if (!article) throw error(404, 'Article not found')

  const viewerProfileId = await getViewerProfileId(locals.user)
  const role = locals.user?.role ?? null
  const canEdit =
    viewerProfileId != null &&
    (role === 'writer' || role === 'admin') &&
    canEditArticle({ id: viewerProfileId, role }, article)

  // A draft is visible only to whoever can edit it, as a preview.
  if (article.status !== 'published' && !canEdit) throw error(404, 'Article not found')

  const isAdmin = role === 'admin'
  const comments =
    article.status === 'published'
      ? locals.user
        ? loadViewerThread('article', article.id, locals.user)
        : await loadCommentThread('article', article.id)
      : []

  const meta: PageMeta = {
    title: article.title,
    description: joinDescription([
      article.summary || contentPlainText(article.body).replace(/\s+/g, ' ').trim(),
    ]),
    image: article.coverUrl,
    type: 'article',
    largeImage: Boolean(article.coverUrl),
  }

  return {
    article,
    comments,
    canEdit,
    viewer: { profileId: viewerProfileId, isAdmin },
    meta,
  }
}
