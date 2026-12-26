import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { GET } from './+server'

vi.mock('#lib/server/articles/index.ts', () => ({
  articleMediaUrl: (path: string) => `https://storage.test/${path}`,
}))
afterEach(() => vi.unstubAllGlobals())

const PATH = 'a1b2/0f0f-cover.png'
const get = (path: string) => GET({ params: { path } } as unknown as Parameters<typeof GET>[0])

it('serves a small WebP that can be cached for good', async () => {
  const png = await sharp({
    create: { width: 800, height: 600, channels: 3, background: '#784391' },
  })
    .png()
    .toBuffer()
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(png)))
  const res = await get(PATH)
  expect(res.headers.get('content-type')).toBe('image/webp')
  expect(res.headers.get('cache-control')).toContain('immutable')
})

it('falls back to the full image when it cannot be read', async () => {
  vi.stubGlobal('fetch', async () => new Response('nope'))
  await expect(get(PATH)).rejects.toMatchObject({
    status: 302,
    location: `https://storage.test/${PATH}`,
  })
})

it('refuses paths outside the bucket layout without fetching', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  await expect(get('../secrets/x')).rejects.toMatchObject({ status: 404 })
  expect(fetch).not.toHaveBeenCalled()
})
