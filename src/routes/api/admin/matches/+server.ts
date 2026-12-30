import { error, json, type RequestHandler } from '@sveltejs/kit'
import { syncMatchToDiscord } from '#lib/server/discord-events/sync.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { dropOverspentPredictions } from '#lib/server/predictions.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { listAdminMatches } from '#lib/server/admin/dashboard.ts'
import { resolveTargetSeasonId } from '#lib/server/seasons/resolve.ts'
import { normalizeSectionKey } from '#lib/stats/sections.ts'

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function parseScheduledAt(value: unknown): string | null {
  const raw = normalizeOptional(value)
  if (!raw) return null

  // The client sends an absolute UTC ISO string (converted from the viewer's
  // local wall-clock time in the browser). Do NOT accept a bare datetime-local
  // string here — new Date() would reinterpret it in the server's zone (UTC).
  const d = new Date(raw)
  if (!Number.isFinite(d.getTime())) {
    throw error(400, 'Invalid scheduledAt')
  }
  return d.toISOString()
}

export const GET: RequestHandler = async ({ locals, url }) => {
  await requireAdmin(locals.user)
  return json({ matches: await listAdminMatches(url.searchParams.get('seasonId')) })
}

export const POST: RequestHandler = async ({ locals, request, url }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => ({}))

  const teamAId = normalizeOptional(body.teamAId)
  const teamBId = normalizeOptional(body.teamBId)
  const bestOf = Number(body.bestOf ?? 3)
  const scheduledAt = parseScheduledAt(body.scheduledAt)

  if (!teamAId || !teamBId) throw error(400, 'teamAId and teamBId are required')
  if (teamAId === teamBId) throw error(400, 'Teams must be different')
  if (![1, 3, 5].includes(bestOf)) throw error(400, 'bestOf must be one of 1, 3 or 5')

  const { data: teams, error: teamsError } = await supabaseAdmin
    .from('teams')
    .select('id, approval_status')
    .in('id', [teamAId, teamBId])

  if (teamsError) throw error(500, 'Failed to validate teams')
  if ((teams ?? []).length !== 2) throw error(400, 'One or more teams not found')
  if (
    ((teams ?? []) as Array<{ approval_status: string | null }>).some(
      (t) => t.approval_status !== 'approved'
    )
  ) {
    throw error(400, 'Both teams must be approved')
  }

  // Defaults to the active season, but an explicit id lets an admin backfill
  // results for a past season.
  const targetSeasonId = await resolveTargetSeasonId(body.seasonId)

  const now = new Date().toISOString()
  const { data: created, error: createError } = await supabaseAdmin
    .from('matches')
    .insert({
      status: 'scheduled',
      approval_status: 'approved',
      best_of: bestOf,
      scheduled_at: scheduledAt,
      // Optional at creation; the batch generator reads it, and an admin can
      // set it later from the match editor.
      stage: normalizeSectionKey(body.stage),
      team_a_id: teamAId,
      team_b_id: teamBId,
      submitted_by_profile_id: admin.id,
      approved_by_profile_id: admin.id,
      approved_at: now,
      season_id: targetSeasonId,
    })
    .select(
      `
      id,
      season_id,
      stage,
      status,
      approval_status,
      best_of,
      scheduled_at,
      ended_at,
      metadata,
      discord_review,
      team_a_id,
      team_b_id,
      winner_team_id,
      team_a_score,
      team_b_score,
      team_a:teams!matches_team_a_id_fkey (id, name, tag),
      team_b:teams!matches_team_b_id_fkey (id, name, tag)
    `
    )
    .single()

  if (createError || !created) throw error(500, 'Failed to create match')

  await dropOverspentPredictions(created.id)

  inBackground('event sync', () => syncMatchToDiscord(created.id, url.origin))

  return json({ success: true, match: created })
}
