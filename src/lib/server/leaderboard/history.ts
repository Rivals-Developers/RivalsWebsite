import { publicDataCache } from '#lib/server/cache.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { resolveMatchStage } from '#lib/server/stats/from-matches.ts'
import {
  isOutOfGroup,
  type ScoringOptions,
  type StandingsAdjustment,
  type StandingsMatch,
} from '#lib/server/leaderboard/compute.ts'
import {
  weeklyRanks,
  type DatedStandingsMatch,
  type RankPoint,
} from '#lib/server/leaderboard/rank-history.ts'

import { seasonGroupNames, teamGroup } from '#lib/seasons/groups.ts'
import {
  withPlayoffPlacements,
  type DatedBracket,
} from '#lib/server/leaderboard/playoff-placement.ts'
import { getPickemResults, getPublishedPickemContextBySeasonId } from '#lib/server/pickems.ts'

export type { RankPoint }

/** The season's published bracket with a date on every decided slot, or null. */
async function loadDatedBracket(
  seasonId: string,
  matchDates: Map<string, string | null>
): Promise<DatedBracket | null> {
  return publicDataCache.wrap(`dated-bracket:${seasonId}`, async () => {
    const ctx = await getPublishedPickemContextBySeasonId(seasonId)
    if (ctx.event?.format !== 'bracket' || ctx.matches.length === 0) return null
    const { linkedResults, sourceMatchIds } = await getPickemResults(ctx.event, ctx.matches)
    const playedAt: Record<string, number> = {}
    for (const [slot, matchId] of Object.entries(sourceMatchIds)) {
      const at = matchDates.get(matchId)
      const ms = at ? Date.parse(at) : NaN
      if (Number.isFinite(ms)) playedAt[slot] = ms
    }
    return { event: ctx.event, matches: ctx.matches, linkedResults, playedAt }
  }) as Promise<DatedBracket | null>
}

type MatchRow = {
  id: string
  stage: string | null
  designation?: string | null
  out_of_group?: string | boolean | null
  metadata?: Record<string, unknown> | null
  scheduled_at: string | null
  ended_at: string | null
  team_a_id: string
  team_b_id: string
  team_a_score: number | null
  team_b_score: number | null
  winner_team_id: string | null
  match_maps: StandingsMatch['maps'] | null
}

export type SeasonReplay = {
  teams: Array<{ id: string; name: string; group?: string | null }>
  matches: DatedStandingsMatch[]
  adjustments: StandingsAdjustment[]
  scoring: ScoringOptions
}

/**
 * Everything needed to replay a season's standings: its approved, active
 * teams, its completed matches with a date, and the hand adjustments.
 * Null when the teams or matches fail to load.
 */
export async function loadSeasonReplay(seasonId: string): Promise<SeasonReplay | null> {
  return publicDataCache.wrap(
    `season-replay:${seasonId}`,
    () => fetchSeasonReplay(seasonId),
    (value) => value !== null
  ) as Promise<SeasonReplay | null>
}

async function fetchSeasonReplay(seasonId: string): Promise<SeasonReplay | null> {
  const [seasonRes, teamsRes, matchesRes, adjRes, queued] = await Promise.all([
    supabaseAdmin.from('seasons').select('kind, metadata').eq('id', seasonId).maybeSingle(),
    supabaseAdmin
      .from('teams')
      .select('id, name, status, metadata')
      .eq('season_id', seasonId)
      .eq('approval_status', 'approved'),
    supabaseAdmin
      .from('matches')
      .select(
        'id, stage, designation:metadata->>designation, out_of_group:metadata->>out_of_group, scheduled_at, ended_at, team_a_id, team_b_id, team_a_score, team_b_score, winner_team_id, match_maps (team_a_rounds, team_b_rounds, is_voided)'
      )
      .eq('season_id', seasonId)
      .eq('status', 'completed')
      .eq('approval_status', 'approved'),
    supabaseAdmin
      .from('leaderboard_adjustments')
      .select('team_id, wins, losses, map_wins, map_losses, round_diff, points, rank_override')
      .eq('season_id', seasonId),
    loadQueuedTeams(),
  ])
  if (teamsRes.error || matchesRes.error) return null

  // Groups rank separately, so replayed ranks have to know them too.
  const groups = seasonGroupNames(seasonRes.data?.metadata)
  const teams = (
    (teamsRes.data ?? []) as Array<{
      id: string
      name: string
      status: string | null
      metadata: unknown
    }>
  )
    .filter((t) => t.status !== 'disbanded' && !queued.has(t.id))
    .map((t) => ({ id: t.id, name: t.name, group: teamGroup(t.metadata, groups) }))
  const matches: DatedStandingsMatch[] = ((matchesRes.data ?? []) as MatchRow[]).map((m) => ({
    id: m.id,
    stage: resolveMatchStage({
      stage: m.stage,
      designation: m.designation,
      metadata: m.metadata,
    } as never),
    at: m.scheduled_at ?? m.ended_at,
    team_a_id: m.team_a_id,
    team_b_id: m.team_b_id,
    team_a_score: m.team_a_score,
    team_b_score: m.team_b_score,
    winner_team_id: m.winner_team_id,
    out_of_group: m.out_of_group === 'true' || m.out_of_group === true || isOutOfGroup(m.metadata),
    maps: m.match_maps ?? [],
  }))
  const adjustments = (adjRes.error ? [] : (adjRes.data ?? [])) as StandingsAdjustment[]

  return {
    teams,
    matches,
    adjustments,
    scoring: { awardPoints: seasonRes.data?.kind === 'external' },
  }
}

/** Load a season and replay it for one team. Empty when there is nothing to plot. */
export async function loadTeamRankHistory(seasonId: string, teamId: string): Promise<RankPoint[]> {
  const replay = await loadSeasonReplay(seasonId)
  if (!replay) return []
  const { teams, matches, adjustments, scoring } = replay

  const weekly = weeklyRanks(teamId, teams, matches, adjustments, scoring)
  if (weekly.length === 0) return weekly

  // Playoff results take over the line once the bracket starts deciding places.
  const matchDates = new Map(matches.map((m) => [m.id, m.at]))
  const bracket = await loadDatedBracket(seasonId, matchDates).catch(() => null)
  return withPlayoffPlacements(weekly, bracket, teamId)
}
