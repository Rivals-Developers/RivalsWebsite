import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { articleThumb } from './thumb'

const arrayBuffer = (b: Buffer) => new Uint8Array(b).buffer as ArrayBuffer

describe('articleThumb', () => {
  it('shrinks a cover to a small WebP', async () => {
    const cover = await sharp({
      create: { width: 1600, height: 900, channels: 3, background: '#784391' },
    })
      .png()
      .toBuffer()
    const thumb = await articleThumb(arrayBuffer(cover))
    const meta = await sharp(thumb!).metadata()
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 168, 120])
  })

  it('returns null for bytes that are not an image', async () => {
    expect(await articleThumb(arrayBuffer(Buffer.from('nope')))).toBeNull()
  })
})
