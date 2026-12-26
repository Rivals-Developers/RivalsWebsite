import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { publicDataCache, TtlCache } from '#lib/server/cache.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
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
  match_id?: string | null
  profile_id: string | null
  player_name: string | null
  puuid: string | null
}

const ROW_COLUMNS =
  'id, match_id, match_map_id, team_id, profile_id, player_name, puuid, rounds, acs, kills, deaths, assists, adr, kast_pct, hs_pct, fk, fd'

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
  rosters: RosterSpot[],
  matchesWithStats?: ReadonlySet<string>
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
    const { id: _id, match_id: _matchId, player_name, puuid, ...row } = raw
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
    ...(matchesWithStats ? { matchesWithStats } : {}),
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

function quoteOrValue(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

async function loadMatchesHavingStats(matchIds: string[]): Promise<Set<string>> {
  if (matchIds.length === 0) return new Set()
  const { data: rpcRows, error: rpcError } = await supabaseAdmin.rpc('matches_having_map_stats', {
    p_match_ids: matchIds,
  })
  if (!rpcError && Array.isArray(rpcRows)) {
    return new Set((rpcRows as Array<{ match_id: string }>).map((r) => r.match_id))
  }
  // Fallback if the RPC migration hasn't landed yet during a deploy window.
  const found = new Set<string>()
  await Promise.all(
    chunk(matchIds, 200).map(async (ids) => {
      const rows = await fetchAllRowsByKey<{ id: number; match_id: string }>(() =>
        supabaseAdmin.from('player_match_map_stats').select('id, match_id').in('match_id', ids)
      )
      for (const r of rows) found.add(r.match_id)
    })
  )
  return found
}

async function buildPlayerGraph(profileIds: string[]): Promise<MatchGraph> {
  if (profileIds.length === 0) return { matches: [], maps: [], rows: [], rosters: [] }

  const [rawRosters, directRows, directory] = await Promise.all([
    fetchAllRowsByKey<RosterSpot & { id: number }>(() =>
      supabaseAdmin
        .from('team_memberships')
        .select('id, team_id, profile_id, joined_at, left_at')
        .in('profile_id', profileIds)
    ),
    fetchAllRowsByKey<RawMapRow>(() =>
      supabaseAdmin.from('player_match_map_stats').select(ROW_COLUMNS).in('profile_id', profileIds)
    ),
    loadPlayerDirectory(profileIds),
  ])

  // Check for any unlinked legacy map rows that match these players' PUUIDs or Riot/display names.
  const puuidOwner = new Map<string, string>()
  const namePatterns = new Set<string>()
  for (const id of profileIds) {
    const entry = directory.get(id)
    if (!entry) continue
    for (const puuid of entry.puuids) if (puuid) puuidOwner.set(puuid, id)
    const names = [entry.display_name, entry.riot_name, ...entry.riot_ids]
    for (const raw of names) {
      const clean = String(raw ?? '').trim()
      if (!clean) continue
      const base = clean.split('#')[0]?.trim()
      if (base) {
        namePatterns.add(base)
        namePatterns.add(`${base}#%`)
      }
      if (clean !== base) namePatterns.add(clean)
    }
  }

  const orClauses: string[] = []
  for (const puuid of puuidOwner.keys()) orClauses.push(`puuid.eq.${quoteOrValue(puuid)}`)
  for (const name of namePatterns) {
    orClauses.push(
      name.endsWith('#%')
        ? `player_name.ilike.${quoteOrValue(name)}`
        : `player_name.ilike.${quoteOrValue(name)}`
    )
  }

  let unlinkedRows: RawMapRow[] = []
  if (orClauses.length > 0) {
    unlinkedRows = await fetchAllRowsByKey<RawMapRow>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select(ROW_COLUMNS)
        .is('profile_id', null)
        .or(orClauses.join(','))
    )
  }

  // PUUID matches resolve directly; only load the full identity index when a name-only
  // unlinked row exists (so shared/ambiguous handles are still ruled out identically).
  const resolvedUnlinked: RawMapRow[] = []
  let needsIdentityIndex = false
  for (const row of unlinkedRows) {
    const owner = row.puuid ? puuidOwner.get(row.puuid) : undefined
    if (owner) {
      resolvedUnlinked.push({ ...row, profile_id: owner })
    } else {
      needsIdentityIndex = true
      resolvedUnlinked.push(row)
    }
  }
  const identity = needsIdentityIndex ? await loadIdentityIndex() : null

  const allRows = [...directRows, ...resolvedUnlinked]
  const statMatchIds = [
    ...new Set(allRows.map((r) => r.match_id).filter((id): id is string => Boolean(id))),
  ]
  const teamIds = [...new Set(rawRosters.map((r) => r.team_id).filter(Boolean))]

  const matchBuckets = await Promise.all([
    ...chunk(statMatchIds, 100).map((ids) =>
      fetchAllRowsByKey<RawMatch>(() => playedMatches().in('id', ids))
    ),
    ...chunk(teamIds, 50).map((ids) => {
      const list = `(${ids.join(',')})`
      return fetchAllRowsByKey<RawMatch>(() =>
        playedMatches().or(`team_a_id.in.${list},team_b_id.in.${list}`)
      )
    }),
  ])

  const matchById = new Map<string, RawMatch>()
  for (const bucket of matchBuckets) {
    for (const m of bucket) matchById.set(m.id, m)
  }
  const rawMatches = [...matchById.values()]

  const statMatchSet = new Set(statMatchIds)
  // Any match from a player's roster where none of these players had a stat row may still
  // have stats for other players (meaning this player sat out). Check in SQL so roster
  // fallback only applies to true stat-less matches.
  const rosterOnlyMatchIds = rawMatches.map((m) => m.id).filter((id) => !statMatchSet.has(id))
  const extraMatchesWithStats = await loadMatchesHavingStats(rosterOnlyMatchIds)
  const matchesWithStats = new Set<string>([...statMatchSet, ...extraMatchesWithStats])

  const rosters: RosterSpot[] = rawRosters.map(({ id: _id, ...spot }) => spot)
  return assembleGraph(rawMatches, allRows, identity, rosters, matchesWithStats)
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

const playerGraphCache = new TtlCache<MatchGraph>({ ttlMs: 5 * 60_000, maxEntries: 50 })

/**
 * Only the matches, maps, stat rows, and rosters belonging to these players:
 * all that `comparePlayers` needs, without scanning the whole league.
 */
export function loadPlayerGraph(profileIds: string[]): Promise<MatchGraph> {
  const ids = [...new Set(profileIds)].sort()
  return playerGraphCache.wrap(ids.join(), () => buildPlayerGraph(ids))
}

const teamGraphCache = new TtlCache<TeamGraph>({ ttlMs: 5 * 60_000, maxEntries: 50 })

/**
 * Only the matches these teams played and their own players' rows: all that
 * `compareTeams` needs. `rosters` is empty, so use `loadPlayerGraph` for players.
 */
export function loadTeamGraph(teamIds: string[]): Promise<TeamGraph> {
  const ids = [...new Set(teamIds)].sort()
  return teamGraphCache.wrap(ids.join(), () => buildTeamGraph(ids))
}

/** Whether a season has any completed approved match without a resolvable stage. */
export async function seasonHasUntaggedMatches(seasonId: string): Promise<boolean> {
  return publicDataCache.wrap(`compare:season-untagged:${seasonId}`, async () => {
    const { data, error } = await supabaseAdmin
      .from('matches')
      .select('stage, designation:metadata->>designation')
      .eq('season_id', seasonId)
      .eq('status', 'completed')
      .eq('approval_status', 'approved')
    if (error) return false
    return ((data ?? []) as Array<{ stage: string | null; designation: string | null }>).some(
      (m) => !resolveMatchStageKey(m.stage, m.designation)
    )
  }) as Promise<boolean>
}
