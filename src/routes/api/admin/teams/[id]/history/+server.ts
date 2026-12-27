import { error, json, type RequestHandler } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { lineageOf, loadContinuesOptions, loadTeamLinks } from '#lib/server/teams/history.ts'

/** Hide a recorded change (a typo fix, a wrong upload) from the public history, or restore it. */
export const PATCH: RequestHandler = async ({ locals, request, params }) => {
  const adminProfile = await requireAdmin(locals.user)
  const teamId = params.id ?? ''
  const body = await request.json().catch(() => ({}))
  const changeId = Number(body.changeId)
  if (!teamId || !Number.isInteger(changeId) || typeof body.hidden !== 'boolean') {
    throw error(400, 'Missing changeId or hidden')
  }

  // The list also shows changes from the team's earlier seasons.
  const lineage = lineageOf(teamId, await loadTeamLinks())
  const { data: change, error: updateError } = await supabaseAdmin
    .from('team_identity_changes')
    .update({ hidden: body.hidden })
    .eq('id', changeId)
    .in('team_id', lineage)
    .select('id, team_id, field, old_value, new_value')
    .maybeSingle()
  if (updateError) throw error(500, 'Failed to update team history')
  if (!change) throw error(404, 'Change not found')

  await logAdminAction({
    adminProfileId: adminProfile.id,
    actionType: body.hidden ? 'team_change_hidden' : 'team_change_restored',
    targetTable: 'team_identity_changes',
    targetId: String(changeId),
    details: {
      teamId: change.team_id,
      field: change.field,
      from: change.old_value,
      to: change.new_value,
    },
  })
  return json({ success: true })
}

/** Say which earlier season's team this is the same team as. Null makes it a new team. */
export const PUT: RequestHandler = async ({ locals, request, params }) => {
  const adminProfile = await requireAdmin(locals.user)
  const teamId = params.id ?? ''
  const body = await request.json().catch(() => ({}))
  const continuesTeamId = body.continuesTeamId
  if (!teamId || (continuesTeamId !== null && typeof continuesTeamId !== 'string')) {
    throw error(400, 'Missing continuesTeamId')
  }

  const { data: team, error: teamError } = await supabaseAdmin
    .from('teams')
    .select('id, season_id, continues_team_id')
    .eq('id', teamId)
    .maybeSingle()
  if (teamError) throw error(500, 'Failed to load team')
  if (!team) throw error(404, 'Team not found')

  if (continuesTeamId) {
    const options = await loadContinuesOptions(teamId, team.season_id as string | null)
    if (!options.some((o) => o.value === continuesTeamId)) {
      throw error(400, 'Pick a team from an earlier season')
    }
    // Seasons without a start date can't be ordered, so rule out a loop directly.
    const others = (await loadTeamLinks()).filter((l) => l.id !== teamId)
    if (lineageOf(teamId, others).includes(continuesTeamId)) {
      throw error(400, 'That team already continues this one')
    }
  }

  const { error: updateError } = await supabaseAdmin
    .from('teams')
    .update({ continues_team_id: continuesTeamId || null })
    .eq('id', teamId)
  if (updateError) {
    if (updateError.code === '23505') {
      throw error(409, 'Another team is already linked to that one')
    }
    throw error(500, 'Failed to link team')
  }

  await logAdminAction({
    adminProfileId: adminProfile.id,
    actionType: continuesTeamId ? 'team_linked' : 'team_unlinked',
    targetTable: 'teams',
    targetId: teamId,
    details: { previous: team.continues_team_id ?? null, next: continuesTeamId || null },
  })
  return json({ success: true })
}
