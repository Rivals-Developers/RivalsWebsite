import { error } from '@sveltejs/kit'

import {
  normalizeRollingPayload,
  rankRolling,
  revealedPicks,
  rollingPickProblem,
  scoreRolling,
  type RollingBoardEntry,
  type RollingPayload,
  type RollingSlot,
} from '#lib/rolling-pickems.ts'
import {
  getPickemContextBySeasonId,
  type PickemContext,
  type PickemPublicSubmission,
} from '#lib/server/pickems.ts'
import { loadRollingSlots } from '#lib/server/rolling-fixtures.ts'
import { fetchAllRowsByKeyResult } from '#lib/server/supabase/fetch-all.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/** Loading, scoring and saving for a rolling pick'em. The rules are in `#lib/rolling-pickems.ts`. */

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
async function loadEntries(eventId: string): Promise<Entry[]> {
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

export type RollingBoards = {
  total: RollingBoardEntry[]
  /** Newest week first; only people who had a pick decided that week. */
  weeks: Array<{ week: number; entries: RollingBoardEntry[] }>
}

export function buildRollingBoards(slots: RollingSlot[], entries: Entry[]): RollingBoards {
  const board = (within: RollingSlot[]) =>
    entries.map((e) => ({ user: e.user, ...scoreRolling(within, e.payload) }))
  const weeks = [...new Set(slots.map((s) => s.week))]
    .filter((w): w is number => w !== null)
    .sort((a, b) => b - a)
  return {
    total: rankRolling(board(slots)),
    weeks: weeks.map((week) => ({
      week,
      entries: rankRolling(
        board(slots.filter((s) => s.week === week)).filter((e) => e.decided > 0)
      ),
    })),
  }
}

/** The matchups and boards everyone sees. Nobody's picks are in it: those load one person at a time. */
export async function loadRollingDisplay(ctx: PickemContext) {
  const [slots, entries] = await Promise.all([loadRollingSlots(ctx), loadEntries(ctx.event!.id)])
  return { slots, boards: buildRollingBoards(slots, entries), submissions: scored(slots, entries) }
}

function scored(slots: RollingSlot[], entries: Entry[]): PickemPublicSubmission[] {
  return entries.map((e) => ({
    id: e.id,
    score: scoreRolling(slots, e.payload).score,
    submittedAt: e.submittedAt,
    payload: { picks: {} },
    user: e.user,
  }))
}

/** Everyone's score, in the shape the season total and the final post read. */
export async function listRollingSubmissions(
  ctx: PickemContext
): Promise<PickemPublicSubmission[]> {
  return (await loadRollingDisplay(ctx)).submissions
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
async function requireRolling(seasonId: string): Promise<PickemContext> {
  const ctx = await getPickemContextBySeasonId(seasonId, 'matchups')
  if (!ctx.event?.rolling || ctx.event.status === 'draft') throw error(404, 'Pick’em not found')
  return ctx
}

/** Someone's picks on matches that have started. The rest stay hidden, even from admins. */
export async function loadRevealedPicks(
  seasonId: string,
  profileId: string
): Promise<RollingPayload> {
  const ctx = await requireRolling(seasonId)
  const [slots, payload] = await Promise.all([
    loadRollingSlots(ctx),
    loadRollingPicks(ctx.event!.id, profileId),
  ])
  return revealedPicks(slots, payload)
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
  const slot = slots.find((s) => s.key === input.slotKey)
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

/** Who plays along but has no pick on this match, while it can still be picked. */
export async function loadMissingPickers(
  seasonId: string,
  matchId: string
): Promise<{ seasonCode: string; view: string; profileIds: string[] } | null> {
  const ctx = await getPickemContextBySeasonId(seasonId, 'matchups')
  if (!ctx.event?.rolling || ctx.event.status !== 'open') return null
  const [slots, entries] = await Promise.all([loadRollingSlots(ctx), loadEntries(ctx.event.id)])
  const slot = slots.find((s) => s.matchId === matchId)
  if (slot?.state !== 'open' || !slot.counts) return null
  return {
    seasonCode: ctx.season.code,
    view: slot.kind === 'stage' ? slot.groupKey : 'weekly',
    profileIds: entries.filter((e) => !e.payload.picks[slot.key]).map((e) => e.user.id),
  }
}
