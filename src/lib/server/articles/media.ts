import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { sanitizeFilename } from '#lib/server/upload.ts'
import { ARTICLE_MEDIA_BUCKET, articleMediaUrl } from './index'
import { ARTICLE_IMAGE_TYPES, MAX_ARTICLE_IMAGE_BYTES } from '#lib/content/article-media.ts'

/** Object paths are never reused, so the bytes behind a URL never change. */
const CACHE_CONTROL = '31536000'

/**
 * Stores one image for an article body or cover under `<profileId>/<uuid>-<name>`.
 * The editor shrinks photos before sending them; GIFs arrive as-is so they keep
 * their animation, which is what the size cap is sized for.
 */
export async function uploadArticleImage(
  profileId: string,
  file: File
): Promise<{ path: string; url: string }> {
  if (!(ARTICLE_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    throw error(400, 'Images must be PNG, JPEG, WebP or GIF')
  }
  if (file.size > MAX_ARTICLE_IMAGE_BYTES) {
    throw error(400, 'Images must be 5 MB or smaller')
  }

  const cleanName = sanitizeFilename(file.name || 'image') || 'image'
  const path = `${profileId}/${crypto.randomUUID()}-${cleanName}`
  const { error: uploadError } = await supabaseAdmin.storage
    .from(ARTICLE_MEDIA_BUCKET)
    .upload(path, new Uint8Array(await file.arrayBuffer()), {
      contentType: file.type,
      cacheControl: CACHE_CONTROL,
      upsert: false,
    })
  if (uploadError) {
    console.error('[articles] image upload failed', uploadError.message)
    throw error(500, 'Failed to upload the image')
  }
  return { path, url: articleMediaUrl(path)! }
}
