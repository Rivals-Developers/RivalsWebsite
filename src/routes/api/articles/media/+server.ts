import { error, json, type RequestHandler } from '@sveltejs/kit'

import { requireWriter } from '#lib/server/auth/profile.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { uploadArticleImage } from '#lib/server/articles/media.ts'

/** Upload one image for an article. Multipart: field `file`. Returns { path, url }. */
export const POST: RequestHandler = async ({ locals, request }) => {
  const writer = await requireWriter(locals.user)

  await enforceRateLimit(`article:media:${writer.id}`, {
    limit: 30,
    windowMs: 60_000,
    message: 'Too many uploads at once. Wait a moment and try again.',
  })

  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File) || file.size <= 0) throw error(400, 'Choose an image to upload')

  return json(await uploadArticleImage(writer.id, file))
}
