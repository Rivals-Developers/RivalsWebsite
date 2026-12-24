import { json, error } from '@sveltejs/kit'
import type { RequestHandler } from './$types'

import { requireWriter } from '#lib/server/auth/profile.ts'
import { ArticleConflictError, deleteArticle, saveArticle } from '#lib/server/articles/index.ts'
import { announceArticlePublished } from '#lib/server/discord/announce.ts'
import { parseSaveBody } from '../save-body'

/** Update an article. Body: { article, expectedUpdatedAt, status?, pinned?, authorProfileId? }. */
export const PUT: RequestHandler = async ({ locals, params, request }) => {
  const writer = await requireWriter(locals.user)
  const body = await request.json().catch(() => null)
  if (!body) throw error(400, 'Invalid request')

  const { article, status, pinned, authorProfileId, expectedUpdatedAt } = parseSaveBody(body)
  try {
    const saved = await saveArticle(writer, params.id, article, {
      status,
      pinned,
      authorProfileId,
      expectedUpdatedAt,
    })
    announceArticlePublished(saved)
    return json({ article: saved })
  } catch (err) {
    if (err instanceof ArticleConflictError) throw error(409, err.message)
    throw err
  }
}

export const DELETE: RequestHandler = async ({ locals, params }) => {
  const writer = await requireWriter(locals.user)
  await deleteArticle(writer, params.id)
  return json({ success: true })
}
