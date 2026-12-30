import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getPickemTeamsByIds } from '#lib/server/pickems.ts'
import type { PickemTeam } from '#lib/pickems.ts'
import { seasonGroupNames } from '#lib/seasons/groups.ts'
import {
  buildStageBrackets,
  stageSlots,
  type StageBracketData,
  type StageMatchInput,
} from '#lib/seasons/stage-brackets.ts'

type MatchRow = {
  id: string
  designation: string | null
  status: string
  team_a_id: string
  team_b_id: string
  team_a_score: number | null
  team_b_score: number | null
  winner_team_id: string | null
  scheduled_at: string | null
  ended_at: string | null
  forfeit: unknown
  match_maps: Array<{
    team_a_rounds: number | null
    team_b_rounds: number | null
    is_voided: boolean | null
  }> | null
}

/** Rounds won across a series, or nulls when a map's score is missing. */
function seriesRounds(maps: MatchRow['match_maps']) {
  const counted = (maps ?? []).filter((m) => !m.is_voided)
  const complete = counted.every((m) => m.team_a_rounds !== null && m.team_b_rounds !== null)
  if (counted.length === 0 || !complete) return { roundsA: null, roundsB: null }
  return {
    roundsA: counted.reduce((sum, m) => sum + m.team_a_rounds!, 0),
    roundsB: counted.reduce((sum, m) => sum + m.team_b_rounds!, 0),
  }
}

export function toStageMatch(row: MatchRow): StageMatchInput {
  return {
    id: row.id,
    designation: row.designation,
    status: row.status,
    teamAId: row.team_a_id,
    teamBId: row.team_b_id,
    scoreA: row.team_a_score,
    scoreB: row.team_b_score,
    winnerId: row.winner_team_id,
    at: row.scheduled_at ?? row.ended_at,
    forfeit: Boolean(row.forfeit),
    ...seriesRounds(row.match_maps),
  }
}

/**
 * A season's Swiss, LCQ and Grudge Match brackets, from the matches whose designation names one.
 * Empty when there are none, and when they can't be loaded: the page works without them.
 */
export async function loadStageBrackets(
  seasonId: string,
  teamCount: number,
  { all = false }: { all?: boolean } = {}
): Promise<StageBracketData[]> {
  const { data, error } = await supabaseAdmin
    .from('matches')
    .select(
      'id, designation:metadata->>designation, status, team_a_id, team_b_id, team_a_score, team_b_score, winner_team_id, scheduled_at, ended_at, forfeit:metadata->forfeit, match_maps (team_a_rounds, team_b_rounds, is_voided)'
    )
    .eq('season_id', seasonId)
    .eq('approval_status', 'approved')
    .not('metadata->>designation', 'is', null)
  if (error) {
    console.error('Failed to load the stage brackets:', error)
    return []
  }
  return buildStageBrackets(((data ?? []) as MatchRow[]).map(toStageMatch), {
    teamCount,
    all,
  })
}

/** Groups in a season whose teams reach playoffs through the Swiss stages and the LCQ. */
export const STAGE_GROUPS = 4
/** Until every team is in, the LCQ is drawn at the size the rulebook gives it. */
const FULL_SEASON_TEAMS = 24

export type PickemStages = { brackets: StageBracketData[]; teams: Record<string, PickemTeam> }

/** Every stage for the pick'em page, empty ones included; null for a season without them. */
export async function loadPickemStages(seasonId: string): Promise<PickemStages | null> {
  const { data: season } = await supabaseAdmin
    .from('seasons')
    .select('metadata')
    .eq('id', seasonId)
    .maybeSingle()
  if (seasonGroupNames(season?.metadata).length !== STAGE_GROUPS) return null

  const brackets = await loadStageBrackets(seasonId, FULL_SEASON_TEAMS, { all: true })
  if (brackets.length === 0) return null
  const ids = brackets
    .flatMap(stageSlots)
    .flatMap((slot) => [slot.teamAId, slot.teamBId])
    .filter((id): id is string => id !== null)
  const teams = await getPickemTeamsByIds([...new Set(ids)])
  return { brackets, teams: Object.fromEntries(teams.map((team) => [team.id, team])) }
}
