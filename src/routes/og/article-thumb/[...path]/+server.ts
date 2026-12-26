import type { Config } from '@sveltejs/adapter-vercel'
import { error, redirect, type RequestHandler } from '@sveltejs/kit'
import { isArticleMediaPath } from '#lib/content/articles.ts'
import { articleMediaUrl } from '#lib/server/articles/index.ts'
import { articleThumb } from '#lib/server/articles/thumb.ts'

/** Same settings as the other /og routes, so sharp stays out of the main function. */
export const config: Config = { memory: 1024 }

/** A small version of an article cover. Object paths are never reused, so it never changes. */
export const GET: RequestHandler = async ({ params }) => {
  const path = params.path ?? ''
  if (!isArticleMediaPath(path)) throw error(404, 'Image not found')

  const original = articleMediaUrl(path)!
  const res = await fetch(original, { signal: AbortSignal.timeout(5000) }).catch(() => null)
  if (res && (res.status === 400 || res.status === 404)) throw error(404, 'Image not found')

  const thumb = res?.ok ? await articleThumb(await res.arrayBuffer()) : null
  // Slow storage or an unreadable file: the full image still works.
  if (!thumb) redirect(302, original, { external: true })

  return new Response(new Uint8Array(thumb), {
    headers: {
      'content-type': 'image/webp',
      'cache-control': 'public, max-age=31536000, s-maxage=31536000, immutable',
    },
  })
}
