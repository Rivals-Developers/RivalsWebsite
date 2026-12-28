import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { uploadLogo } from '#lib/server/logo-upload.ts'
import { invalidateFinalPlacements } from '#lib/server/seasons/finalPlacementsCache.ts'
import { inBackground, postTeamLogo } from '#lib/server/discord/announce.ts'
import { isRoleId } from '#lib/server/discord/team-pings.ts'

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const PATCH: RequestHandler = async ({ locals, request, params }) => {
  const adminProfile = await requireAdmin(locals.user)

  const teamId = normalizeOptional(params.id)
  if (!teamId) throw error(400, 'Missing team id')

  const { data: existing, error: existingError } = await supabaseAdmin
    .from('teams')
    .select('id, name, tag, logo_path, metadata, status, approval_status, discord_role_id')
    .eq('id', teamId)
    .maybeSingle()

  if (existingError || !existing) throw error(404, 'Team not found')

  const form = await request.formData().catch(() => null)
  if (!form) throw error(400, 'Invalid form data')

  const name = normalizeOptional(form.get('name'))
  const tag = normalizeOptional(form.get('tag'))
  const status = normalizeOptional(form.get('status')) ?? existing.status
  const clearLogo = String(form.get('clearLogo') ?? '').toLowerCase() === 'true'
  const logo = form.get('logo')

  if (!name || name.length < 2 || name.length > 48) {
    throw error(400, 'Team name must be 2-48 characters')
  }

  if (!tag) {
    throw error(400, 'Team tag is required')
  }

  if (!/^[A-Za-z0-9]{2,4}$/.test(tag)) {
    throw error(400, 'Team tag must be 2-4 characters (letters/numbers)')
  }

  if (!['active', 'inactive', 'disbanded'].includes(status)) {
    throw error(400, 'Invalid team status')
  }

  // Absent leaves the role alone; empty clears it.
  const discordRoleId = form.has('discordRoleId')
    ? normalizeOptional(form.get('discordRoleId'))
    : existing.discord_role_id
  if (discordRoleId !== null && !isRoleId(discordRoleId)) {
    throw error(400, 'The Discord role ID must be the number from Copy Role ID')
  }

  let logoPath = clearLogo ? null : existing.logo_path
  if (logo instanceof File && logo.size > 0) {
    logoPath = await uploadLogo('admin', logo)
  }

  if (!logoPath) {
    throw error(400, 'Team logo is required')
  }

  const metadata = {
    ...(existing.metadata ?? {}),
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('teams')
    .update({
      name,
      tag: tag ? tag.toUpperCase() : null,
      status,
      logo_path: logoPath,
      metadata,
      discord_role_id: discordRoleId,
    })
    .eq('id', teamId)
    .select('id, name, tag, status, logo_path, metadata, discord_role_id')
    .single()

  if (updateError || !updated) {
    if (updateError?.code === '23505') {
      throw error(409, 'Team name or tag conflicts with another approved team')
    }
    throw error(500, 'Failed to update team')
  }

  // The database keeps the public history of names, tags and logos; this records who did it.
  const fields = ['name', 'tag', 'status', 'logo_path', 'discord_role_id'] as const
  const changed = fields.filter((field) => updated[field] !== existing[field])
  if (changed.length > 0) {
    const pick = (row: typeof existing | typeof updated) =>
      Object.fromEntries(changed.map((field) => [field, row[field]]))
    await logAdminAction({
      adminProfileId: adminProfile.id,
      actionType: 'team_updated',
      targetTable: 'teams',
      targetId: teamId,
      details: { previous: pick(existing), next: pick(updated) },
    })
  }

  // A status change moves the team in or out of its season's finishes.
  if (status !== existing.status) invalidateFinalPlacements()
  // A new name, tag or logo updates the team's #team-logos post.
  inBackground('team logo', () => postTeamLogo(teamId, 'edit'))

  return json({ success: true, team: updated })
}
