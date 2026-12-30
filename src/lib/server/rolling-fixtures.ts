import { error } from '@sveltejs/kit'

import type { PickemContext } from '#lib/server/pickems.ts'
import type { PickemStatus } from '#lib/pickems.ts'
import {
  buildRollingSlots,
  buildSisterFixtures,
  normalizeSisterPairs,
  type RollingFixture,
  type RollingMatch,
  type RollingSlot,
  type SisterPair,
} from '#lib/rolling-pickems.ts'
import { seasonGroupNames, teamGroup } from '#lib/seasons/groups.ts'
import { resolveSeasonSchedule, type SeasonSchedule } from '#lib/seasons/schedule.ts'
import { hasStageBrackets, parseStageDesignation } from '#lib/seasons/stage-brackets.ts'
import { resolveMatchStageKey } from '#lib/stats/sections.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/** A rolling pick'em's matchups: built from the season's groups, and read back with their matches. */

type MatchRow = {
  id: string
  status: string
  stage: string | null
  designation: string | null
  out_of_group: string | null
  forfeit_kind: string | null
  team_a_id: string
  team_b_id: string
  winner_team_id: string | null
  scheduled_at: string | null
  started_at: string | null
  ended_at: string | null
  created_at: string
  /** Written by the database when a match replaces one that was just removed. */
  carried_from?: { match_id: string; created_at: string; designation: string | null } | null
}

function toRollingMatch(row: MatchRow, stages: boolean): RollingMatch {
  const bracketOf = (designation: string | null) =>
    stages ? (parseStageDesignation(designation)?.stage ?? null) : null
  const from = row.carried_from
  return {
    id: row.id,
    status: row.status,
    stage: resolveMatchStageKey(row.stage, row.designation),
    bracket: bracketOf(row.designation),
    outOfGroup: row.out_of_group === 'true',
    noShow: row.forfeit_kind === 'no_show',
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    winnerId: row.winner_team_id,
    scheduledAt: row.scheduled_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    carriedFrom: from
      ? {
          matchId: from.match_id,
          createdAt: from.created_at,
          bracket: bracketOf(from.designation),
        }
      : null,
  }
}

type RollingContext = Pick<PickemContext, 'season' | 'event' | 'matches'>

/** Every pickable matchup of a rolling pick'em as it stands right now. */
export async function loadRollingSlots(ctx: RollingContext): Promise<RollingSlot[]> {
  return (await loadRollingSeason(ctx)).slots
}

/** The same matchups, with the season dates they were read against. */
export async function loadRollingSeason(
  ctx: RollingContext
): Promise<{ slots: RollingSlot[]; schedule: SeasonSchedule; startsOn: string | null }> {
  const [season, matches] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select('starts_on, metadata')
      .eq('id', ctx.season.id)
      .maybeSingle(),
    supabaseAdmin
      .from('matches')
      .select(
        `id, status, stage, designation:metadata->>designation, out_of_group:metadata->>out_of_group,
         forfeit_kind:metadata->forfeit->>kind, carried_from:metadata->carried_from, team_a_id, team_b_id, winner_team_id,
         scheduled_at, started_at, ended_at, created_at`
      )
      .eq('season_id', ctx.season.id)
      .eq('approval_status', 'approved'),
  ])
  if (season.error || matches.error) throw error(500, 'Failed to load pick’em matches')

  const fixtures: RollingFixture[] = ctx.matches.flatMap((m) =>
    m.teamAId && m.teamBId
      ? [{ slotKey: m.slotKey, groupKey: m.groupKey, teamAId: m.teamAId, teamBId: m.teamBId }]
      : []
  )
  const stages = hasStageBrackets(season.data?.metadata)
  const schedule = resolveSeasonSchedule(season.data?.metadata)
  const startsOn = (season.data?.starts_on as string | null) ?? null
  const slots = buildRollingSlots(
    fixtures,
    ((matches.data ?? []) as unknown as MatchRow[]).map((row) => toRollingMatch(row, stages)),
    {
      schedule,
      seasonStartsOn: startsOn,
      now: Date.now(),
      closed: ctx.event?.status === 'locked' || ctx.event?.status === 'scored',
    }
  )
  return { slots, schedule, startsOn }
}

/**
 * The matchups to save for a rolling pick'em: every pair of sister-group teams, plus any earlier
 * matchup that already started, so a team that left its group keeps the results people picked.
 */
export async function planRollingFixtures(
  existing: PickemContext,
  rolling: unknown,
  status: PickemStatus
): Promise<{ sisters: SisterPair[]; fixtures: RollingFixture[] }> {
  const seasonId = existing.season.id
  const [season, teams] = await Promise.all([
    supabaseAdmin.from('seasons').select('metadata').eq('id', seasonId).maybeSingle(),
    supabaseAdmin
      .from('teams')
      .select('id, name, status, metadata')
      .eq('season_id', seasonId)
      .eq('approval_status', 'approved'),
  ])
  if (season.error || teams.error) throw error(500, 'Failed to load the season’s groups')

  const groups = seasonGroupNames(season.data?.metadata)
  const sisters = normalizeSisterPairs((rolling as { sisters?: unknown }).sisters, groups)
  const fixtures = buildSisterFixtures(
    (teams.data ?? [])
      .filter((t) => t.status !== 'disbanded')
      .map((t) => ({
        id: t.id as string,
        name: t.name as string,
        group: teamGroup(t.metadata, groups),
      })),
    sisters
  )
  if (status !== 'draft' && fixtures.length === 0) {
    throw error(400, 'Pair up the groups, and give them teams, before opening the pick’em')
  }

  if (existing.event?.rolling && existing.matches.length > 0) {
    const built = new Set(fixtures.map((f) => f.slotKey))
    const started = (await loadRollingSlots({ ...existing, event: null })).filter(
      (s) => s.kind === 'assigned' && s.state !== 'open' && !built.has(s.key)
    )
    fixtures.push(
      ...started.map(({ key, groupKey, teamAId, teamBId }) => ({
        slotKey: key,
        groupKey,
        teamAId,
        teamBId,
      }))
    )
  }
  return { sisters, fixtures }
}
