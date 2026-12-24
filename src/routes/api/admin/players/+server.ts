import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'

export const GET: RequestHandler = async ({ locals }) => {
  await requireAdmin(locals.user)

  const { data: profiles, error: loadError } = await fetchAllRowsResult(() =>
    supabaseAdmin
      .from('profiles')
      .select('id, display_name, created_at')
      .order('display_name', { ascending: true })
      .order('id')
  )
  if (loadError) throw error(500, 'Failed to load users')

  const normalized = (profiles ?? []).map((p) => ({
    profile_id: p.id,
    display_name: p.display_name ?? null,
    created_at: p.created_at ?? null,
  }))

  return json({ players: normalized })
}
