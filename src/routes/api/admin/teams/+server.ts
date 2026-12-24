import { error, json, type RequestHandler } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { uploadLogo } from '#lib/server/logo-upload.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { listAdminTeams } from '#lib/server/admin/dashboard.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { inBackground, postTeamLogo } from '#lib/server/discord/announce.ts'
import { resolveTargetSeasonId } from '#lib/server/seasons/resolve.ts'

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const GET: RequestHandler = async ({ locals, url }) => {
  await requireAdmin(locals.user)

  const teams = await listAdminTeams(url.searchParams.get('seasonId'))
  return json({
    queue: teams.filter((team) => team.approval_status === 'pending'),
    approved: teams.filter((team) => team.approval_status === 'approved'),
  })
}

export const POST: RequestHandler = async ({ locals, request }) => {
  let uploadedLogoPath: string | null = null

  try {
    const adminProfile = await requireAdmin(locals.user)

    const form = await request.formData().catch(() => null)
    if (!form) throw error(400, 'Invalid form data')

    const name = normalizeOptional(form.get('name'))
    const tag = normalizeOptional(form.get('tag'))
    const logo = form.get('logo')

    if (!name) throw error(400, 'Team name is required')
    if (name.length < 2 || name.length > 48) throw error(400, 'Team name must be 2-48 characters')

    if (!tag) throw error(400, 'Team tag is required')
    if (!/^[A-Za-z0-9]{2,4}$/.test(tag)) {
      throw error(400, 'Team tag must be 2-4 characters (letters/numbers)')
    }

    if (!(logo instanceof File) || logo.size <= 0) {
      throw error(400, 'Team logo is required')
    }

    if (logo instanceof File && logo.size > 0) {
      uploadedLogoPath = await uploadLogo('admin', logo)
    }

    // Defaults to the active season; an explicit id lets an admin add teams
    // to a past season when backfilling its history.
    const targetSeasonId = await resolveTargetSeasonId(form.get('seasonId'))

    const now = new Date().toISOString()
    const { data: created, error: createError } = await supabaseAdmin
      .from('teams')
      .insert({
        name,
        tag: tag ? tag.toUpperCase() : null,
        logo_path: uploadedLogoPath,
        status: 'active',
        approval_status: 'approved',
        approval_notes: 'Created by administrator',
        submitted_by_profile_id: adminProfile.id,
        approved_by_profile_id: adminProfile.id,
        approved_at: now,
        season_id: targetSeasonId,
        metadata: {
          match_import_names: [],
          leaderboard_import_tags: [],
        },
      })
      .select('id, name, tag, logo_path, approval_status, created_at')
      .single()

    if (createError || !created) {
      if (createError?.code === '23505') {
        throw error(409, 'Team name or tag conflicts with an existing approved team')
      }
      throw error(500, createError?.message || 'Failed to create team')
    }

    await logAdminAction({
      adminProfileId: adminProfile.id,
      actionType: 'team_created',
      targetTable: 'teams',
      targetId: created.id,
      details: {
        name: created.name,
        tag: created.tag,
      },
    })

    const createdId = created.id as string
    inBackground('team logo', () => postTeamLogo(createdId))
    return json({ success: true, team: created })
  } catch (err) {
    if (uploadedLogoPath) {
      await supabaseAdmin.storage.from('team-logos').remove([uploadedLogoPath])
    }

    const e = err as { status?: number; message?: string; body?: { message?: string } }
    const status = typeof e?.status === 'number' ? e.status : 500
    const message = (e?.body?.message ?? e?.message ?? 'Failed to create team') as string
    return json({ success: false, message }, { status })
  }
}

export const PATCH: RequestHandler = async ({ locals, request }) => {
  const adminProfile = await requireAdmin(locals.user)
  const body = await request.json()

  const teamId = normalizeOptional(body.teamId)
  const action = normalizeOptional(body.action)
  const notes = normalizeOptional(body.notes)
  const moderatedName = normalizeOptional(body.name)
  const moderatedTag = normalizeOptional(body.tag)
  const moderatedLogoPath = normalizeOptional(body.logoPath)

  if (!teamId) {
    throw error(400, 'Missing teamId')
  }

  if (action !== 'approve' && action !== 'reject') {
    throw error(400, "Action must be 'approve' or 'reject'")
  }

  const { data: existingTeam, error: teamError } = await supabaseAdmin
    .from('teams')
    .select('id, approval_status')
    .eq('id', teamId)
    .single()

  if (teamError || !existingTeam) {
    throw error(404, 'Team not found')
  }

  const updatePayload: Record<string, unknown> = {
    approval_status: action === 'approve' ? 'approved' : 'rejected',
    approval_notes: notes,
    approved_by_profile_id: adminProfile.id,
    approved_at: new Date().toISOString(),
  }

  if (action === 'approve') {
    if (moderatedName) {
      if (moderatedName.length < 2 || moderatedName.length > 48) {
        throw error(400, 'Team name must be between 2 and 48 characters')
      }
      updatePayload.name = moderatedName
    }

    const finalTag = moderatedTag
    if (!finalTag || !/^[A-Za-z0-9]{2,4}$/.test(finalTag)) {
      throw error(400, 'Approved team tag must be 2-4 characters (letters/numbers)')
    }
    updatePayload.tag = finalTag.toUpperCase()

    if (moderatedLogoPath !== null) {
      updatePayload.logo_path = moderatedLogoPath
    }
  }

  const { data: updatedTeam, error: updateError } = await supabaseAdmin
    .from('teams')
    .update(updatePayload)
    .eq('id', teamId)
    .select('id, name, tag, logo_path, approval_status, approval_notes, approved_at')
    .single()

  if (updateError || !updatedTeam) {
    if (updateError?.code === '23505') {
      throw error(409, 'Approved team name or tag conflicts with existing approved team')
    }
    throw error(500, 'Failed to update team moderation status')
  }

  await logAdminAction({
    adminProfileId: adminProfile.id,
    actionType: action === 'approve' ? 'team_approved' : 'team_rejected',
    targetTable: 'teams',
    targetId: teamId,
    details: {
      approvalNotes: notes,
      moderatedName,
      moderatedTag,
      moderatedLogoPath,
      previousStatus: existingTeam.approval_status,
      nextStatus: updatedTeam.approval_status,
    },
  })

  if (action === 'approve') {
    const { data: acceptedInvites } = await supabaseAdmin
      .from('team_invites')
      .select('invited_profile_id')
      .eq('team_id', teamId)
      .eq('status', 'accepted')

    if ((acceptedInvites ?? []).length > 0) {
      for (const invite of acceptedInvites ?? []) {
        const { data: existingMembership } = await supabaseAdmin
          .from('team_memberships')
          .select('id')
          .eq('team_id', teamId)
          .eq('profile_id', invite.invited_profile_id)
          .maybeSingle()

        if (!existingMembership) {
          await supabaseAdmin.from('team_memberships').insert({
            team_id: teamId,
            profile_id: invite.invited_profile_id,
            role: 'player',
            is_active: true,
          })
        }
      }
    }
    inBackground('team logo', () => postTeamLogo(teamId))
  }

  return json({ success: true, team: updatedTeam })
}
