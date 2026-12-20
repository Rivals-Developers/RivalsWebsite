import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { env } from '$env/dynamic/public'
import { browser } from '$app/environment'

let cached: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient {
  if (cached) return cached

  const supabaseUrl = env.PUBLIC_SUPABASE_URL?.trim()
  const anonKey = env.PUBLIC_SUPABASE_ANON_KEY?.trim()
  if (!supabaseUrl || !anonKey) {
    throw new Error(
      'Missing PUBLIC_SUPABASE_URL or PUBLIC_SUPABASE_ANON_KEY. ' +
        'Configure them in .env / .env.development.local (see .env.example).'
    )
  }

  cached = createClient(supabaseUrl, anonKey)
  return cached
}

function createBrowserProxy(): SupabaseClient {
  if (!browser) {
    return null as unknown as SupabaseClient
  }

  return new Proxy({} as SupabaseClient, {
    get(_target, prop) {
      const client = getSupabaseClient()
      const value = Reflect.get(client, prop, client)
      return typeof value === 'function' ? value.bind(client) : value
    },
  })
}

export const supabase = createBrowserProxy()
