import { error } from '@sveltejs/kit'

import { GRUDGE_SLOT_KEY, predictedGrudgeSlot } from '#lib/grudge-picks.ts'
import {
  normalizeRollingPayload,
  rollingPickProblem,
  scoreRolling,
  type RollingPayload,
  type RollingSlot,
} from '#lib/rolling-pickems.ts'
import {
  getPickemContextBySeasonId,
  type PickemContext,
  type PickemPublicSubmission,
} from '#lib/server/pickems.ts'
import { loadRollingSlots } from '#lib/server/rolling-fixtures.ts'
import { loadPickemStages } from '#lib/server/seasons/stage-brackets.ts'
import { fetchAllRowsByKeyResult } from '#lib/server/supabase/fetch-all.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/**
 * Loading, scoring and saving the stage picks of a rolling pick'em. The rules are in
 * `#lib/rolling-pickems.ts`; its regular season matches are in `predictions.ts`.
 */

type Entry = {
  id: string
  submittedAt: string
  payload: RollingPayload
  user: { id: string; name: string }
}

type EntryRow = {
  id: string
  profile_id: string
  created_at: string
  payload: unknown
  profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
}

/** Everyone holding at least one pick. */
export async function loadEntries(eventId: string): Promise<Entry[]> {
  const { data, error: loadError } = await fetchAllRowsByKeyResult<EntryRow>(
    () =>
      supabaseAdmin
        .from('pickem_submissions')
        .select(
          'id, profile_id, created_at, payload, profiles!pickem_submissions_profile_id_fkey (display_name)'
        )
        .eq('event_id', eventId) as never
  )
  if (loadError) throw error(500, 'Failed to load pick’em entries')
  return data.flatMap((row) => {
    const payload = normalizeRollingPayload(row.payload)
    if (Object.keys(payload.picks).length === 0) return []
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles
    return [
      {
        id: row.id,
        submittedAt: row.created_at,
        payload,
        user: { id: row.profile_id, name: profile?.display_name?.trim() || 'User' },
      },
    ]
  })
}

/**
 * Everyone's score on the Swiss, LCQ and Grudge Match brackets, in the shape the season total
 * reads. Regular season matches are left out: those are played for points.
 */
export async function listRollingSubmissions(
  ctx: PickemContext,
  slotsRequest: RollingSlot[] | Promise<RollingSlot[]> = loadRollingSlots(ctx)
): Promise<PickemPublicSubmission[]> {
  const [slots, entries] = await Promise.all([slotsRequest, loadEntries(ctx.event!.id)])
  const stage = slots.filter((s) => s.kind === 'stage')
  return entries
    .filter((e) => stage.some((s) => e.payload.picks[s.key]))
    .map((e) => ({
      id: e.id,
      score: scoreRolling(stage, e.payload).score,
      submittedAt: e.submittedAt,
      payload: { picks: {} },
      user: e.user,
    }))
}

export async function loadRollingPicks(
  eventId: string,
  profileId: string
): Promise<RollingPayload> {
  const { data, error: loadError } = await supabaseAdmin
    .from('pickem_submissions')
    .select('payload')
    .eq('event_id', eventId)
    .eq('profile_id', profileId)
    .maybeSingle()
  if (loadError) throw error(500, 'Failed to load picks')
  return normalizeRollingPayload(data?.payload)
}

/** The published rolling pick'em of a season, or a 404. */
export async function requireRolling(seasonId: string): Promise<PickemContext> {
  const ctx = await getPickemContextBySeasonId(seasonId, 'matchups')
  if (!ctx.event?.rolling || ctx.event.status === 'draft') throw error(404, 'Pick’em not found')
  return ctx
}

/** The teams of this season someone is rostered on. */
export async function loadOwnTeamIds(seasonId: string, profileId: string): Promise<string[]> {
  const { data, error: loadError } = await supabaseAdmin
    .from('team_memberships')
    .select('team_id, team:teams!inner (season_id)')
    .eq('profile_id', profileId)
    .eq('is_active', true)
    .is('left_at', null)
    .eq('team.season_id', seasonId)
  if (loadError) throw error(500, 'Failed to load your team')
  return (data ?? []).map((row) => row.team_id as string)
}

/** The Grudge Match someone's saved picks lead to, while the real one isn't posted. */
async function loadPredictedGrudge(eventId: string, seasonId: string, profileId: string) {
  const [stages, { picks }] = await Promise.all([
    loadPickemStages(seasonId),
    loadRollingPicks(eventId, profileId),
  ])
  const slot = stages && predictedGrudgeSlot(stages.brackets, picks)
  if (!slot) {
    throw error(400, 'Pick the 5-8 Swiss 0–1 match and the LCQ final before the Grudge Match')
  }
  return slot
}

/** Save or clear (null) one pick, checked against the matches as they are right now. */
export async function saveRollingPick(input: {
  seasonId: string
  profileId: string
  slotKey: string
  teamId: string | null
}): Promise<RollingPayload> {
  const ctx = await requireRolling(input.seasonId)
  const event = ctx.event!
  if (event.status !== 'open') throw error(400, 'This pick’em is closed')

  const [slots, ownTeamIds] = await Promise.all([
    loadRollingSlots(ctx),
    loadOwnTeamIds(input.seasonId, input.profileId),
  ])
  let slot = slots.find((s) => s.key === input.slotKey)
  if (!slot && input.slotKey === GRUDGE_SLOT_KEY) {
    slot = await loadPredictedGrudge(event.id, input.seasonId, input.profileId)
  }
  if (slot && slot.kind !== 'stage') {
    throw error(400, 'Reload the page: regular season matches take points now')
  }
  const problem = rollingPickProblem(slot, input.teamId, ownTeamIds)
  if (problem) throw error(400, problem)

  const { data, error: saveError } = await supabaseAdmin.rpc('save_pickem_pick', {
    p_event_id: event.id,
    p_season_id: event.seasonId,
    p_profile_id: input.profileId,
    p_kind: event.format,
    p_slot_key: input.slotKey,
    p_team_id: input.teamId,
  })
  if (saveError) {
    console.error('Failed to save a pick:', saveError)
    throw error(500, 'Failed to save your pick')
  }
  return normalizeRollingPayload(data)
}
