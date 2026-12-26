import { RealtimeClient } from '@supabase/realtime-js'
import { env } from '$env/dynamic/public'

let cached: RealtimeClient | null = null

/**
 * The browser's Supabase Realtime connection. Uses realtime-js on its own because the full
 * supabase-js client also bundles auth, database and storage code the browser never calls.
 */
export function getRealtimeClient(): RealtimeClient {
  if (cached) return cached

  const supabaseUrl = env.PUBLIC_SUPABASE_URL?.trim()
  const anonKey = env.PUBLIC_SUPABASE_ANON_KEY?.trim()
  if (!supabaseUrl || !anonKey) {
    throw new Error(
      'Missing PUBLIC_SUPABASE_URL or PUBLIC_SUPABASE_ANON_KEY. ' +
        'Configure them in .env / .env.development.local (see .env.example).'
    )
  }

  // The same endpoint and credentials supabase-js would use.
  const endpoint = new URL('realtime/v1', supabaseUrl.replace(/\/*$/, '/'))
  endpoint.protocol = endpoint.protocol.replace('http', 'ws')
  cached = new RealtimeClient(endpoint.href, {
    params: { apikey: anonKey },
    accessToken: async () => anonKey,
  })
  return cached
}
