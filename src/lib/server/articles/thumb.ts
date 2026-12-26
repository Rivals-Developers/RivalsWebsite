import sharp from 'sharp'

/** The home sidebar shows covers at 56×40; three times that stays sharp on phones. */
const WIDTH = 168
const HEIGHT = 120

/** A small still WebP of a cover, or null when sharp cannot read it. GIFs become their first frame. */
export async function articleThumb(bytes: ArrayBuffer): Promise<Buffer | null> {
  try {
    return await sharp(Buffer.from(bytes))
      .rotate()
      .resize(WIDTH, HEIGHT, { fit: 'cover' })
      .webp({ quality: 78 })
      .toBuffer()
  } catch {
    return null
  }
}
