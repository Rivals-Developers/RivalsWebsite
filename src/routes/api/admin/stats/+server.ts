import { json, error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'

type RawStatRow = {
  player_name?: string | null
  agents?: string | null
  [key: string]: unknown
}

export const POST = async ({ locals, request }: { locals: App.Locals; request: Request }) => {
  const admin = await requireAdmin(locals.user)

  const body = await request.json().catch(() => ({}))
  const rows = body?.rows
  const sourceFilename = typeof body?.sourceFilename === 'string' ? body.sourceFilename.trim() : ''
  const displayName = typeof body?.displayName === 'string' ? body.displayName.trim() : ''

  if (!Array.isArray(rows) || rows.length === 0) {
    throw error(400, 'No rows provided')
  }

  const MAX_ROWS = 1000
  if (rows.length > MAX_ROWS) {
    throw error(400, `Too many rows provided; maximum is ${MAX_ROWS}`)
  }
  // Every approved Riot ID (and alias) per player, for name matching.
  const { data: profiles, error: profilesError } = await supabaseAdmin
    .from('player_directory')
    .select('id:profile_id, display_name, riot_ids')

  if (profilesError) {
    console.error('Error fetching profiles:', profilesError)
    throw error(500, 'Failed to fetch profiles: ' + profilesError.message)
  }

  const normalizeKey = (value: string) => value.trim().toLowerCase()
  const normalizeBase = (value: string) => value.split('#')[0]?.trim().toLowerCase()

  const profileMap = new Map<string, string>()
  for (const p of profiles ?? []) {
    // Display name first, so a Riot ID or alias wins a clash.
    for (const name of [p.display_name, ...((p.riot_ids as string[] | null) ?? [])]) {
      if (!name) continue
      const full = normalizeKey(name)
      const base = normalizeBase(name)
      profileMap.set(full, p.id)
      if (base && base !== full) profileMap.set(base, p.id)
    }
  }

  // Build insert rows with server-side profile matching
  let matched = 0
  let unmatched = 0

  const batchId = crypto.randomUUID()
  const importedAt = new Date().toISOString()

  const insertRows = (rows as RawStatRow[]).map((row) => {
    const profileId = row.player_name
      ? (profileMap.get(normalizeKey(row.player_name)) ??
        profileMap.get(normalizeBase(row.player_name)) ??
        null)
      : null
    if (profileId) {
      matched++
    } else {
      unmatched++
    }

    return {
      player_name: row.player_name,
      profile_id: profileId,
      agents: row.agents ?? null,
      games: row.games ?? null,
      games_won: row.games_won ?? null,
      games_lost: row.games_lost ?? null,
      rounds: row.rounds ?? null,
      rounds_won: row.rounds_won ?? null,
      rounds_lost: row.rounds_lost ?? null,
      acs: row.acs ?? null,
      kd: row.kd ?? null,
      kast_pct: row.kast_pct ?? null,
      adr: row.adr ?? null,
      kills: row.kills ?? null,
      kpg: row.kpg ?? null,
      kpr: row.kpr ?? null,
      deaths: row.deaths ?? null,
      dpg: row.dpg ?? null,
      dpr: row.dpr ?? null,
      assists: row.assists ?? null,
      apg: row.apg ?? null,
      apr: row.apr ?? null,
      fk: row.fk ?? null,
      fkpg: row.fkpg ?? null,
      fd: row.fd ?? null,
      fdpg: row.fdpg ?? null,
      hs_pct: row.hs_pct ?? null,
      plants: row.plants ?? null,
      plants_per_game: row.plants_per_game ?? null,
      defuses: row.defuses ?? null,
      defuses_per_game: row.defuses_per_game ?? null,
      econ_rating: row.econ_rating ?? null,
      league_rank: row.league_rank ?? null,
      import_batch_id: batchId,
      imported_by_profile_id: admin.id,
      imported_at: importedAt,
    }
  })

  // Track unmatched rows in stat_import_errors (best-effort; table may not exist yet)
  const errorRows = insertRows
    .map((r, idx) => ({ row: r, idx }))
    .filter((x) => !x.row.profile_id)
    .map((x) => ({
      batch_id: batchId,
      row_number: x.idx + 2,
      field_name: 'player_name',
      error_code: 'unmatched_player',
      error_message: `No user matched for "${x.row.player_name}"`,
      row_payload: x.row,
    }))

  const batchPayload: Record<string, unknown> = {
    id: batchId,
    uploaded_by_profile_id: admin.id,
    source_filename: sourceFilename || 'add-stats.csv',
    display_name: displayName || sourceFilename || 'Stats Import',
    // Weekly imports were retired; every upload is an aggregate.
    import_kind: 'aggregate',
    week_label: null,
    status: 'applied',
    dry_run: false,
    row_count: insertRows.length,
    accepted_count: matched,
    rejected_count: unmatched,
    metadata: {
      import_type: 'rivals_group_stats',
      import_kind: 'aggregate',
      week_label: null,
    },
  }

  const { error: batchInsertError } = await supabaseAdmin
    .from('stat_import_batches')
    .insert(batchPayload)

  // If stat_import_batches isn't deployed yet, don't block import.
  if (batchInsertError) {
    console.warn('Failed to write stat_import_batches row:', batchInsertError)
  }

  if (errorRows.length > 0) {
    const { error: errInsertError } = await supabaseAdmin
      .from('stat_import_errors')
      .insert(errorRows)
    if (errInsertError) {
      console.warn('Failed to write stat_import_errors rows:', errInsertError)
    }
  }

  const { error: insertError } = await supabaseAdmin.from('rivals_group_stats').insert(insertRows)

  if (insertError) {
    console.error('Error inserting stats:', insertError)
    throw error(500, 'Failed to import stats: ' + insertError.message)
  }

  return json({
    success: true,
    imported: insertRows.length,
    matched,
    unmatched,
    batch_id: batchId,
  })
}
