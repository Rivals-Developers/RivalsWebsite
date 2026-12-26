import { createClient } from '@supabase/supabase-js'
import { expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/public', () => ({
  env: { PUBLIC_SUPABASE_URL: 'https://demo.supabase.co', PUBLIC_SUPABASE_ANON_KEY: 'anon' },
}))

it('connects where supabase-js would, with the same key', async () => {
  const { getRealtimeClient } = await import('./realtime')
  const full = createClient('https://demo.supabase.co', 'anon').realtime
  const ours = getRealtimeClient()
  expect(ours.endpointURL()).toBe(full.endpointURL())
  expect(await ours.accessToken?.()).toBe(await full.accessToken?.())
  expect(getRealtimeClient()).toBe(ours)
})
