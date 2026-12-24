import { json, error, type RequestHandler } from '@sveltejs/kit'

import { requireWriter } from '#lib/server/auth/profile.ts'
import { saveArticle } from '#lib/server/articles/index.ts'
import { announceArticlePublished } from '#lib/server/discord/announce.ts'
import { parseSaveBody } from './save-body'

/** Create an article. Body: { article, status?, pinned?, authorProfileId? }. */
export const POST: RequestHandler = async ({ locals, request }) => {
  const writer = await requireWriter(locals.user)
  const body = await request.json().catch(() => null)
  if (!body) throw error(400, 'Invalid request')

  const { article, status, pinned, authorProfileId } = parseSaveBody(body)
  const saved = await saveArticle(writer, null, article, {
    status,
    pinned,
    authorProfileId,
    expectedUpdatedAt: null,
  })
  announceArticlePublished(saved)
  return json({ article: saved })
}
