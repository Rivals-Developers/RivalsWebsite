import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { loadIdentityIndex, type IdentityIndex } from '#lib/server/players/identity.ts'
import { resolveMatchStageKey } from '#lib/stats/sections.ts'
import {
  normalizeRosterDates,
  type GraphMap,
  type GraphMapRow,
  type GraphMatch,
  type MatchGraph,
  type RosterSpot,
} from './compute'

type RawMapRow = Omit<GraphMapRow, 'profile_id' | 'match_id'> & {
  id: number
  profile_id: string | null
  player_name: string | null
  puuid: string | null
}

const ROW_COLUMNS =
  'id, match_map_id, team_id, profile_id, player_name, puuid, rounds, acs, kills, deaths, assists, adr, kast_pct, hs_pct, fk, fd'

type RawMatch = Omit<GraphMatch, 'stage'> & {
  stage: string | null
  designation: string | null
  match_maps: Array<Omit<GraphMap, 'match_id'> & { is_voided: boolean | null }>
}

/** Played matches with their maps, so neither repeats the other's ids. */
const playedMatches = () =>
  supabaseAdmin
    .from('matches')
    .select(
      `id, season_id, team_a_id, team_b_id, winner_team_id, team_a_score, team_b_score, scheduled_at, stage,
       designation:metadata->>designation,
       match_maps (id, map_name, team_a_rounds, team_b_rounds, is_voided)`
    )
    .eq('status', 'completed')
    .eq('approval_status', 'approved')
    .order('id', { referencedTable: 'match_maps' })

function assembleGraph(
  rawMatches: RawMatch[],
  rawRows: RawMapRow[],
  identity: IdentityIndex | null,
  rosters: RosterSpot[]
): MatchGraph {
  // One stage key per match, read the same way the stats generator reads it.
  const matches: GraphMatch[] = []
  const maps: GraphMap[] = []
  const matchIdByMap = new Map<string, string>()
  for (const { designation, stage, match_maps, ...match } of rawMatches) {
    matches.push({ ...match, stage: resolveMatchStageKey(stage, designation) })
    for (const { is_voided, ...map } of match_maps) {
      if (is_voided) continue
      maps.push({ ...map, match_id: match.id })
      matchIdByMap.set(map.id, match.id)
    }
  }

  // Rows imported before a player claimed their profile carry only a Riot
  // name or PUUID; resolve those the same way the rest of the site does.
  const rows: GraphMapRow[] = []
  for (const raw of rawRows) {
    const matchId = matchIdByMap.get(raw.match_map_id)
    if (!matchId) continue
    const { id: _id, player_name, puuid, ...row } = raw
    rows.push({
      ...row,
      match_id: matchId,
      profile_id: row.profile_id ?? identity?.resolve(player_name, puuid) ?? null,
    })
  }

  return {
    matches,
    maps,
    rows,
    rosters: normalizeRosterDates(rosters, matches),
  }
}

async function buildMatchGraph(): Promise<MatchGraph> {
  const [matches, rows, identity, rawRosters] = await Promise.all([
    fetchAllRowsByKey<RawMatch>(playedMatches),
    fetchAllRowsByKey<RawMapRow>(() =>
      supabaseAdmin.from('player_match_map_stats').select(ROW_COLUMNS)
    ),
    loadIdentityIndex(),
    fetchAllRowsByKey<RosterSpot & { id: number }>(() =>
      supabaseAdmin
        .from('team_memberships')
        .select('id, team_id, profile_id, joined_at, left_at')
        .not('profile_id', 'is', null)
    ),
  ])
  const rosters: RosterSpot[] = rawRosters.map(({ id: _id, ...spot }) => spot)
  return assembleGraph(matches, rows, identity, rosters)
}

/** `agents` lists what each player picked on every map of these teams, approved or not. */
export type TeamGraph = MatchGraph & {
  agents: Array<{ profile_id: string | null; agents: string | null }>
}

async function buildTeamGraph(teamIds: string[]): Promise<TeamGraph> {
  const list = `(${teamIds.join(',')})`
  const [matches, teamRows] = await Promise.all([
    fetchAllRowsByKey<RawMatch>(() =>
      playedMatches().or(`team_a_id.in.${list},team_b_id.in.${list}`)
    ),
    fetchAllRowsByKey<RawMapRow & { agents: string | null }>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select(`${ROW_COLUMNS}, agents`)
        .in('team_id', teamIds)
    ),
  ])
  const rows = teamRows.map(({ agents: _agents, ...row }) => row)
  // Matching names to profiles reads every profile, so only when a row needs it.
  const identity = rows.some((r) => !r.profile_id) ? await loadIdentityIndex() : null
  return {
    ...assembleGraph(matches, rows, identity, []),
    agents: teamRows.map(({ profile_id, agents }) => ({ profile_id, agents })),
  }
}

/**
 * The whole league's match history in one object. A few thousand small rows
 * today; cached for five minutes so a burst of comparisons costs one load.
 */
const graphCache = new TtlCache<MatchGraph>({ ttlMs: 5 * 60_000, maxEntries: 1 })

export function loadMatchGraph(): Promise<MatchGraph> {
  return graphCache.wrap('all', buildMatchGraph)
}

const teamGraphCache = new TtlCache<TeamGraph>({ ttlMs: 5 * 60_000, maxEntries: 50 })

/**
 * Only the matches these teams played and their own players' rows: all that
 * `compareTeams` needs. `rosters` is empty, so use `loadMatchGraph` for players.
 */
export function loadTeamGraph(teamIds: string[]): Promise<TeamGraph> {
  const ids = [...new Set(teamIds)].sort()
  return teamGraphCache.wrap(ids.join(), () => buildTeamGraph(ids))
}
