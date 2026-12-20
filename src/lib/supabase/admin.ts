import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/private'

let cached: SupabaseClient | null = null

function getSupabaseAdmin(): SupabaseClient {
  if (cached) return cached

  const supabaseUrl = env.SUPABASE_URL?.trim()
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. ' +
        'Configure them in .env / .env.development.local (see .env.example).'
    )
  }

  cached = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  })
  return cached
}

/**
 * Service-role Supabase client. Lazily initialized so build/test imports
 * without env vars succeed, while any actual DB call fails fast instead of
 * silently targeting localhost with a placeholder key.
 */
export const supabaseAdmin: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getSupabaseAdmin()
    const value = Reflect.get(client, prop, client)
    return typeof value === 'function' ? value.bind(client) : value
  },
})
