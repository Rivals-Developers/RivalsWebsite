import { error, json, type RequestHandler } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { uploadLogo } from '#lib/server/logo-upload.ts'
import { lookupPlayer } from '#lib/server/players/directory.ts'
import { createNotification } from '#lib/server/notifications/index.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { normalizeOptional, isImageFile } from '#lib/server/upload.ts'
import { syncSeasonAccolades } from '#lib/server/accolades/season-sync.ts'

export const GET: RequestHandler = async ({ locals }) => {
  await requireAdmin(locals.user)

  const [{ data: accolades, error: fetchError }, { data: assignments, error: assignError }] =
    await Promise.all([
      supabaseAdmin
        .from('accolades')
        .select('id, name, logo_path, icon_key, created_at')
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('accolade_assignments')
        .select('id, accolade_id, profile_id, context, source, season_id'),
    ])

  if (fetchError) throw error(500, 'Failed to load accolades')
  if (assignError) throw error(500, 'Failed to load assignments')

  const profileIds = Array.from(
    new Set((assignments ?? []).map((a) => a.profile_id).filter(Boolean))
  )
  const profileById = new Map<string, any>()
  if (profileIds.length > 0) {
    const { data: profiles } = await supabaseAdmin
      .from('profiles')
      .select('id, display_name')
      .in('id', profileIds)
    for (const p of profiles ?? []) profileById.set(p.id, p)
  }

  const assignmentsByAccolade = new Map<string, any[]>()
  for (const a of assignments ?? []) {
    const p = profileById.get(a.profile_id)
    const entry = {
      id: a.id,
      profile_id: a.profile_id,
      display_name: p?.display_name ?? 'Player',
      context: (a as any).context ?? null,
      source: (a as any).source === 'auto' ? 'auto' : 'manual',
    }
    const current = assignmentsByAccolade.get(a.accolade_id) ?? []
    current.push(entry)
    assignmentsByAccolade.set(a.accolade_id, current)
  }

  const result = (accolades ?? []).map((acc: any) => ({
    ...acc,
    icon_key: acc.icon_key ?? null,
    logo_url: acc.logo_path
      ? supabaseAdmin.storage.from('team-logos').getPublicUrl(acc.logo_path).data.publicUrl
      : null,
    assignments: assignmentsByAccolade.get(acc.id) ?? [],
  }))

  return json({ accolades: result })
}

export const POST: RequestHandler = async ({ locals, request }) => {
  let uploadedLogoPath: string | null = null

  try {
    const admin = await requireAdmin(locals.user)
    const form = await request.formData().catch(() => null)
    if (!form) throw error(400, 'Invalid form data')

    const name = normalizeOptional(form.get('name'))
    const logo = form.get('logo')
    const iconKey = normalizeOptional(form.get('icon_key'))

    if (!name) throw error(400, 'Accolade name is required')
    if (name.length < 1 || name.length > 64) throw error(400, 'Name must be 1-64 characters')

    if (logo instanceof File && logo.size > 0) {
      uploadedLogoPath = await uploadLogo('accolades', logo)
    }

    const { data: created, error: createError } = await supabaseAdmin
      .from('accolades')
      .insert({ name, logo_path: uploadedLogoPath, icon_key: iconKey })
      .select('id, name, logo_path, icon_key, created_at')
      .single()

    if (createError || !created) throw error(500, 'Failed to create accolade')

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolade_created',
      targetTable: 'accolades',
      targetId: created.id,
      details: { name },
    })

    return json({
      success: true,
      accolade: {
        ...created,
        logo_url: created.logo_path
          ? supabaseAdmin.storage.from('team-logos').getPublicUrl(created.logo_path).data.publicUrl
          : null,
        assignments: [],
      },
    })
  } catch (err: any) {
    if (uploadedLogoPath) {
      await supabaseAdmin.storage.from('team-logos').remove([uploadedLogoPath])
    }
    const status = typeof err?.status === 'number' ? err.status : 500
    const message = (err?.body?.message ?? err?.message ?? 'Failed to create accolade') as string
    return json({ success: false, message }, { status })
  }
}

export const PATCH: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json()

  const accoladeId = normalizeOptional(body.accoladeId)
  const action = normalizeOptional(body.action)

  // Re-derive every season's placement, MVP and pick'em accolades from its results.
  if (action === 'sync_seasons') {
    const result = await syncSeasonAccolades()

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolades_season_sync',
      targetTable: 'accolade_assignments',
      targetId: null,
      details: { added: result.added.length, removed: result.removed },
    })

    return json({
      success: true,
      added: result.added.length,
      removed: result.removed,
      unmatched: result.unmatched,
    })
  }

  if (!accoladeId) throw error(400, 'Missing accoladeId')

  if (action === 'set_icon_key') {
    const iconKey = typeof body.icon_key === 'string' ? body.icon_key.trim() || null : null

    const { error: updateError } = await supabaseAdmin
      .from('accolades')
      .update({ icon_key: iconKey, updated_at: new Date().toISOString() })
      .eq('id', accoladeId)

    if (updateError) throw error(500, 'Failed to update accolade icon')

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolade_icon_updated',
      targetTable: 'accolades',
      targetId: accoladeId,
      details: { icon_key: iconKey },
    })

    return json({ success: true, icon_key: iconKey })
  }

  if (action === 'rename') {
    const name = normalizeOptional(body.name)
    if (!name) throw error(400, 'Name is required')

    const { error: updateError } = await supabaseAdmin
      .from('accolades')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', accoladeId)

    if (updateError) throw error(500, 'Failed to rename accolade')

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolade_renamed',
      targetTable: 'accolades',
      targetId: accoladeId,
      details: { name },
    })

    return json({ success: true })
  }

  if (action === 'assign') {
    const playerName = normalizeOptional(body.playerName)
    const context = normalizeOptional(body.context)
    if (!playerName) throw error(400, 'Missing player name')

    // Any Riot ID or alias first, then a display name.
    const byRiotId = await lookupPlayer({ riotId: playerName })
    const { data: profile } = byRiotId
      ? { data: { id: byRiotId.profile_id, display_name: byRiotId.display_name } }
      : await supabaseAdmin
          .from('profiles')
          .select('id, display_name')
          .ilike('display_name', playerName)
          .limit(1)
          .maybeSingle()

    if (!profile)
      throw error(
        404,
        `No player found matching "${playerName}". The player must have a profile page (check /players).`
      )

    const { data: assignment, error: insertError } = await supabaseAdmin
      .from('accolade_assignments')
      .insert({ accolade_id: accoladeId, profile_id: profile.id, context })
      .select('id')
      .single()

    if (insertError || !assignment) throw error(500, 'Failed to assign accolade')

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolade_assigned',
      targetTable: 'accolade_assignments',
      targetId: accoladeId,
      details: { profileId: profile.id, playerName },
    })

    const { data: accolade } = await supabaseAdmin
      .from('accolades')
      .select('name')
      .eq('id', accoladeId)
      .maybeSingle()
    await createNotification({
      recipientProfileId: profile.id,
      type: 'accolade_awarded',
      title: accolade?.name ? `You earned an accolade: ${accolade.name}` : 'You earned an accolade',
      body: context,
      link: `/players/${profile.id}`,
      actorProfileId: admin.id,
      entityType: 'accolade',
      entityId: accoladeId,
    })

    const displayName = profile.display_name ?? 'Player'
    return json({
      success: true,
      assignment: { id: assignment.id, profile_id: profile.id, display_name: displayName, context },
    })
  }

  if (action === 'unassign') {
    const assignmentId = normalizeOptional(body.assignmentId)
    if (!assignmentId) throw error(400, 'Missing assignmentId')

    // An automatic award would come straight back on the next sync, so
    // remember that an admin took it away.
    const { data: existing } = await supabaseAdmin
      .from('accolade_assignments')
      .select('accolade_id, profile_id, season_id, source')
      .eq('id', assignmentId)
      .maybeSingle()
    if (existing?.source === 'auto' && existing.season_id) {
      const { error: dismissError } = await supabaseAdmin.from('accolade_auto_dismissals').upsert({
        accolade_id: existing.accolade_id,
        profile_id: existing.profile_id,
        season_id: existing.season_id,
        dismissed_by: admin.id,
      })
      if (dismissError) throw error(500, 'Failed to unassign accolade')
    }

    const { error: deleteError } = await supabaseAdmin
      .from('accolade_assignments')
      .delete()
      .eq('id', assignmentId)

    if (deleteError) throw error(500, 'Failed to unassign accolade')

    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'accolade_unassigned',
      targetTable: 'accolade_assignments',
      targetId: assignmentId,
      details: { accoladeId },
    })

    return json({ success: true })
  }

  throw error(400, 'Unsupported action')
}

export const PUT: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const form = await request.formData().catch(() => null)
  if (!form) throw error(400, 'Invalid form data')

  const accoladeId = normalizeOptional(form.get('accoladeId'))
  if (!accoladeId) throw error(400, 'Missing accoladeId')

  const { data: accolade } = await supabaseAdmin
    .from('accolades')
    .select('id, logo_path')
    .eq('id', accoladeId)
    .maybeSingle()

  if (!accolade) throw error(404, 'Accolade not found')

  const logo = form.get('logo')
  if (!(logo instanceof File) || logo.size <= 0) throw error(400, 'Logo file is required')
  if (!isImageFile(logo)) throw error(400, 'Logo must be an image file')

  if (accolade.logo_path) {
    await supabaseAdmin.storage.from('team-logos').remove([accolade.logo_path])
  }

  const objectPath = await uploadLogo('accolades', logo)

  const { error: updateError } = await supabaseAdmin
    .from('accolades')
    .update({ logo_path: objectPath, updated_at: new Date().toISOString() })
    .eq('id', accoladeId)

  if (updateError) throw error(500, 'Failed to update accolade logo')

  const logo_url = supabaseAdmin.storage.from('team-logos').getPublicUrl(objectPath).data.publicUrl

  await logAdminAction({
    adminProfileId: admin.id,
    actionType: 'accolade_logo_updated',
    targetTable: 'accolades',
    targetId: accoladeId,
    details: { logoPath: objectPath },
  })

  return json({ success: true, logo_url })
}

export const DELETE: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json()
  const accoladeId = normalizeOptional(body.accoladeId)

  if (!accoladeId) throw error(400, 'Missing accoladeId')

  const { data: accolade } = await supabaseAdmin
    .from('accolades')
    .select('id, name, logo_path')
    .eq('id', accoladeId)
    .maybeSingle()

  if (!accolade) throw error(404, 'Accolade not found')

  if (accolade.logo_path) {
    await supabaseAdmin.storage.from('team-logos').remove([accolade.logo_path])
  }

  const { error: deleteError } = await supabaseAdmin.from('accolades').delete().eq('id', accoladeId)

  if (deleteError) throw error(500, 'Failed to delete accolade')

  await logAdminAction({
    adminProfileId: admin.id,
    actionType: 'accolade_deleted',
    targetTable: 'accolades',
    targetId: accoladeId,
    details: { name: accolade.name },
  })

  return json({ success: true })
}
