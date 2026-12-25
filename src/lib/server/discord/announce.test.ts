import { expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))
const loaded = vi.hoisted(() => [] as string[])
vi.mock('satori', () => (loaded.push('satori'), { default: () => '' }))
vi.mock('sharp', () => (loaded.push('sharp'), { default: () => ({}) }))

it('stays clear of the image libraries, which most routes using it never need', async () => {
  await import('./announce')
  expect(loaded).toEqual([])
})
