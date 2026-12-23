import { describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))

import { supabaseAdmin } from './admin'

describe('supabaseAdmin', () => {
  it('fails fast on first use when SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing', () => {
    expect(() => supabaseAdmin.from('profiles')).toThrow(
      /Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY/
    )
  })
})
