import { redirect, error } from '@sveltejs/kit'
import type { PageServerLoad } from './$types'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { errorMessage } from '#lib/server/errors.ts'
import { runRivalsBatchQuery } from '#lib/server/stats/rivals-batch.ts'
import { isAllTimeBatch } from '#lib/server/stats/all-time.ts'

type StatBatchRow = {
  id: string
  display_name: string | null
  source_filename: string | null
  import_kind: string | null
  week_label: string | null
  section: string | null
  created_at: string
  row_count: number | null
  metadata: {
    import_kind?: string | null
    week_label?: string | null
    generated_from_matches?: boolean
    auto_refresh?: boolean
    source_season_id?: string | null
    source_stages?: unknown
  } | null
  sort_order: number | null
}

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) {
    throw redirect(303, '/auth/login?returnTo=/admin/stats-import')
  }

  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, role')
    .eq('auth0_sub', locals.user.sub)
    .single()

  if (profileError || !profile) {
    throw error(403, 'Profile not found')
  }

  if (profile.role !== 'admin') {
    throw error(403, 'Access denied. Administrator privileges required.')
  }

  // Every approved Riot ID (and alias) per player, for CSV name matching.
  const { data: profiles, error: profilesError } = await supabaseAdmin
    .from('player_directory')
    .select('id:profile_id, display_name, riot_ids')
    .order('display_name', { ascending: true })

  if (profilesError) {
    throw error(500, errorMessage(profilesError) || 'Failed to load profiles')
  }

  // Seasons the batch generator can be scoped to.
  const { data: seasonRows } = await supabaseAdmin
    .from('seasons')
    .select('id, code, name, is_active')
    .order('starts_on', { ascending: false, nullsFirst: false })

  return {
    profiles: profiles ?? [],
    seasons: (seasonRows ?? []).map((s) => ({
      id: s.id as string,
      code: (s.code as string | null) ?? null,
      name: (s.name as string | null) ?? null,
      is_active: Boolean(s.is_active),
    })),
    // For manual ordering, sectioning and ID visibility.
    batches: await (async () => {
      const { data: rows, error: batchError } = await runRivalsBatchQuery<StatBatchRow[]>(
        (select) =>
          supabaseAdmin
            .from('stat_import_batches')
            .select(select)
            .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
            .order('sort_order', { ascending: true, nullsFirst: false })
            .order('created_at', { ascending: false })
            .limit(200)
            .returns<StatBatchRow[]>()
      )

      if (batchError) return []

      return (rows ?? []).map((b) => ({
        id: b.id,
        display_name: b.display_name ?? b.source_filename ?? b.id,
        import_kind: b.import_kind ?? b.metadata?.import_kind ?? null,
        week_label: b.week_label ?? b.metadata?.week_label ?? null,
        section: b.section ?? null,
        created_at: b.created_at,
        sort_order: b.sort_order ?? null,
        row_count: b.row_count ?? 0,
        // Only these can be rebuilt from their source matches.
        generated: Boolean(b.metadata?.generated_from_matches),
        // Summed from CSV-era batches plus every later season's matches.
        all_time: isAllTimeBatch(b.metadata),
        // Live batches rebuild themselves on every covered match import.
        auto_refresh: Boolean(b.metadata?.auto_refresh),
        season_id: b.metadata?.source_season_id ?? null,
      }))
    })(),
  }
}
