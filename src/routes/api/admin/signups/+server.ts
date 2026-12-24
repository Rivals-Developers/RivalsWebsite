import { error, json, type RequestHandler } from '@sveltejs/kit'

import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  computeSignupValue,
  normalizeDiscordHandle,
  normalizeOptional,
  parseAdjustment,
  parseScore,
} from '#lib/server/signups/index.ts'
import {
  loadPerformanceFor,
  loadPerformanceForPlayers,
  loadScoringContext,
} from '#lib/server/signups/performance.ts'
import { rescoreSeasonSignups } from '#lib/server/signups/rescore.ts'
import type { PerformanceScale } from '#lib/signups/formula.ts'
import { createNotification } from '#lib/server/notifications/index.ts'
import { loadAltAccounts, syncPrimaryRiotName } from '#lib/server/players/riot-accounts.ts'
import { withSignupRiotIds } from '#lib/server/signups/riot-ids.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { syncRatingsList } from '#lib/server/discord/ratings.ts'

// Every column, so a deploy that lands before the high_cap_override migration still loads.
const SELECT_COLUMNS = '*'

export const GET: RequestHandler = async ({ locals, url }) => {
  await requireAdmin(locals.user)

  const status = url.searchParams.get('status') ?? 'all'
  const seasonId = url.searchParams.get('seasonId')

  let query = supabaseAdmin
    .from('player_signups')
    .select(SELECT_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(500)

  if (status !== 'all') query = query.eq('status', status)
  if (seasonId === '__none__') query = query.is('season_id', null)
  else if (seasonId) query = query.eq('season_id', seasonId)

  const { data: signups, error: listError } = await query
  if (listError) throw error(500, 'Failed to load signups')

  if (!signups?.length) return json({ signups: [] })
  const rows = await withSignupRiotIds(signups)

  // Attach the player's profile so the UI can show a stable identity even
  // when the submitted display name differs.
  const profileIds = Array.from(new Set(rows.map((r) => r.profile_id)))
  const { data: profiles } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name, discord_username')
    .in('id', profileIds)

  const profileById = new Map((profiles ?? []).map((p) => [p.id, p]))
  // A player's alts are reviewed inside their signup.
  const alts = await loadAltAccounts(profileIds)
  // Performance is shown in the score breakdown; none means no league stats.
  const performance = await loadPerformanceForPlayers(rows.map((r) => r.profile_id))
  // Each season's scale, so the page can recompute a score live from edited ranks.
  const seasonIds = [...new Set(rows.map((r) => r.season_id).filter((id): id is string => !!id))]
  const scales = new Map<string, PerformanceScale | null>(
    await Promise.all(
      seasonIds.map(async (id) => [id, (await loadScoringContext(id)).scale] as const)
    )
  )

  return json({
    signups: rows.map((row) => {
      const profile = profileById.get(row.profile_id)
      const perf = performance.get(row.profile_id)
      return {
        ...row,
        performance: perf
          ? { perf: perf.perf, rankThen: perf.rankThen, trust: perf.trust, seasons: perf.seasons }
          : null,
        scale: (row.season_id && scales.get(row.season_id)) || null,
        alts: (alts.get(row.profile_id) ?? []).map(({ id, riotId, status }) => ({
          id,
          riotId,
          status,
        })),
        profile: {
          id: row.profile_id,
          name: profile?.display_name ?? 'Unknown player',
          // Saved from their Discord login; stands in for a blank signup handle.
          discord_username: profile?.discord_username ?? null,
        },
      }
    }),
  })
}

export const PATCH: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => ({}))

  const id = normalizeOptional(body.id)
  if (!id) throw error(400, 'Signup id is required')

  const { data: existing } = await supabaseAdmin
    .from('player_signups')
    .select(
      'id, profile_id, season_id, status, current_rank, peak_rank, computed_value, manual_adjustment'
    )
    .eq('id', id)
    .maybeSingle()

  if (!existing) throw error(404, 'Signup not found')
  const [{ display_name: currentRiotName }] = await withSignupRiotIds([existing])

  // The Riot name this save leaves, synced to the primary account below.
  const displayName =
    body.displayName !== undefined ? normalizeOptional(body.displayName) : currentRiotName

  const scoring = existing.season_id
    ? await loadScoringContext(existing.season_id)
    : { performance: null, scale: null, locked: false }
  // Locked ratings keep a scored signup's ranks and score as they were; only
  // a manual adjustment or override changes its rating from then on.
  const frozen = scoring.locked && existing.computed_value != null
  const currentRank = frozen
    ? existing.current_rank
    : (normalizeOptional(body.currentRank) ?? existing.current_rank)
  const peakRank = frozen
    ? existing.peak_rank
    : (normalizeOptional(body.peakRank) ?? existing.peak_rank)
  const computedValue = frozen
    ? Number(existing.computed_value)
    : computeSignupValue({
        current_rank: currentRank,
        peak_rank: peakRank,
        performance:
          scoring.performance?.get(existing.profile_id) ??
          (scoring.performance ? null : await loadPerformanceFor(existing.profile_id)),
        scale: scoring.scale,
      })

  // `undefined` leaves the adjustment alone; blank clears it to 0.
  const manualAdjustment =
    body.manualAdjustment === undefined
      ? existing.manual_adjustment
      : parseAdjustment(body.manualAdjustment)
  if (manualAdjustment == null) throw error(400, 'Adjustment must be a number')

  const status = normalizeOptional(body.status)
  if (status && !['pending', 'approved', 'rejected'].includes(status)) {
    throw error(400, 'status must be pending, approved, or rejected')
  }

  const updates: Record<string, unknown> = {
    current_rank: currentRank,
    peak_rank: peakRank,
    computed_value: computedValue,
    manual_adjustment: manualAdjustment,
  }
  // Left out means left alone: the admin tab never sends these, so a save (or the
  // auto-save after a Riot lookup) must not wipe a legacy override or a note.
  if (body.manualValueOverride !== undefined) {
    updates.manual_value_override =
      body.manualValueOverride === null ? null : parseScore(body.manualValueOverride)
  }
  // Whether they count toward the Immortal-level limit; null goes by the rule.
  if (body.highCapOverride !== undefined) {
    if (body.highCapOverride !== null && typeof body.highCapOverride !== 'boolean') {
      throw error(400, 'highCapOverride must be true, false, or null')
    }
    updates.high_cap_override = body.highCapOverride
  }
  if (body.adminNotes !== undefined) {
    updates.admin_notes = normalizeOptional(body.adminNotes)
  }

  // The signup's Riot name is the player's primary Riot account; correcting it
  // here corrects it everywhere.
  if (displayName && displayName !== currentRiotName) {
    await syncPrimaryRiotName(existing.profile_id, displayName)
  }
  if (body.discordHandle !== undefined) {
    updates.discord_handle = normalizeDiscordHandle(body.discordHandle)
  }

  if (status) {
    // Back to pending means no one has reviewed it any more.
    const reviewed = status !== 'pending'
    updates.status = status
    updates.reviewed_by_profile_id = reviewed ? admin.id : null
    updates.reviewed_at = reviewed ? new Date().toISOString() : null
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('player_signups')
    .update(updates)
    .eq('id', id)
    .select(SELECT_COLUMNS)
    .single()

  if (updateError) {
    console.error('Failed to update signup:', updateError)
    throw error(500, 'Failed to update signup')
  }

  // Let the player know an admin acted on their signup.
  if (status === 'approved') {
    await createNotification({
      recipientProfileId: existing.profile_id,
      type: 'signup_approved',
      title: 'Your signup was approved',
      body: 'You are in — see your registration on your account page.',
      link: '/account',
      actorProfileId: admin.id,
    })
  } else if (status === 'rejected') {
    await createNotification({
      recipientProfileId: existing.profile_id,
      type: 'signup_rejected',
      title: 'Your signup was not approved',
      body: updated.admin_notes ? `Note from an admin: ${updated.admin_notes}` : null,
      link: '/account',
      actorProfileId: admin.id,
    })
  }

  // The season's scale is built from its signups' ranks (rejected ones left
  // out), so new ranks or a move in or out of rejected can shift everyone.
  const poolChanged =
    currentRank !== existing.current_rank ||
    peakRank !== existing.peak_rank ||
    (existing.status === 'rejected') !== (updated.status === 'rejected')
  let othersChanged = false
  if (poolChanged && existing.season_id) {
    const { changes, approvedChanged } = await rescoreSeasonSignups(existing.season_id)
    othersChanged = approvedChanged
    // This signup was scored on the scale before its own change; take the rescored value.
    const own = changes.find((c) => c.profileId === existing.profile_id)
    if (own) updated.computed_value = own.after
  }

  // #ratings lists approved players: approving, un-approving or re-rating one changes it.
  if (existing.status === 'approved' || updated.status === 'approved' || othersChanged) {
    inBackground('ratings list', syncRatingsList)
  }

  // Contact details are published straight from the approved signup (the
  // player page reads it), so approving or rejecting needs no profile write.
  const [signup] = await withSignupRiotIds([updated])
  return json({ success: true, signup })
}

export const DELETE: RequestHandler = async ({ locals, url }) => {
  await requireAdmin(locals.user)

  const id = url.searchParams.get('id')
  if (!id) throw error(400, 'Signup id is required')

  const { data: existing } = await supabaseAdmin
    .from('player_signups')
    .select('status')
    .eq('id', id)
    .maybeSingle()

  const { error: deleteError } = await supabaseAdmin.from('player_signups').delete().eq('id', id)

  if (deleteError) throw error(500, 'Failed to delete signup')
  if (existing?.status === 'approved') inBackground('ratings list', syncRatingsList)

  return json({ success: true })
}
