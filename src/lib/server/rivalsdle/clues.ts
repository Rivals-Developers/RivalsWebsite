import { normalizeAgentKey } from '#lib/icons.ts'
import { parseRank, rankLabel, rankValue } from '#lib/ranks/ranks.ts'
import { finishGroup, type CluePlayer } from '#lib/rivalsdle.ts'
import { isShortStint } from '#lib/server/matches/subs.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { loadSeasonFinalPlacements } from '#lib/server/seasons/finalPlacements.ts'
import { isAllTimeBatch } from '#lib/server/stats/all-time.ts'
import { fetchAllRows, fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/* Everyone who can be guessed in Rivalsdle, with their clue values. Read once a day. */

const MIN_CAREER_MAPS = 10
const MAX_AGENTS = 3

type Ranked = { profileId: string; rank: string }

export type ClueSource = {
  career: { profileId: string; maps: number; acs: number | null }[]
  names: Map<string, string>
  /** Season id to its number, Rivals seasons only. */
  seasons: Map<string, number>
  stints: {
    profileId: string
    joinedAt: string | null
    leftAt: string | null
    team: {
      id: string
      name: string
      tag: string | null
      logo: string | null
      approved: boolean
      seasonId: string | null
    }
  }[]
  /** Team id to the place it finished, for seasons that are over. */
  finishes: Map<string, number>
  /** One entry per map played in a Rivals season. */
  agentMaps: { profileId: string; agents: string }[]
  /** Newest signup first. */
  signupRanks: Ranked[]
  otherRanks: Ranked[]
}

function groupByProfile<T extends { profileId: string }>(rows: T[]) {
  return Map.groupBy(rows, (row) => row.profileId)
}

/** Most played first; ties go to the name, so a day's order never depends on row order. */
function topAgents(maps: { agents: string }[]): string[] {
  const counts = new Map<string, { name: string; maps: number }>()
  for (const { agents } of maps) {
    for (const name of agents.split(/\s+/).filter(Boolean)) {
      const key = normalizeAgentKey(name)
      if (!key) continue
      const entry = counts.get(key) ?? { name, maps: 0 }
      entry.maps++
      counts.set(key, entry)
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.maps - a.maps || a.name.localeCompare(b.name))
    .slice(0, MAX_AGENTS)
    .map((entry) => entry.name)
}

export function buildCluePlayers(source: ClueSource): CluePlayer[] {
  const stints = groupByProfile(source.stints)
  const agentMaps = groupByProfile(source.agentMaps)
  const signupRanks = groupByProfile(source.signupRanks)
  const otherRanks = groupByProfile(source.otherRanks)

  return source.career.flatMap(({ profileId, maps, acs }) => {
    const name = source.names.get(profileId)
    if (maps < MIN_CAREER_MAPS || !name) return []

    const played = (stints.get(profileId) ?? [])
      .flatMap((s) => {
        const season = source.seasons.get(s.team.seasonId ?? '')
        const counts = season && s.team.approved && !isShortStint(s.joinedAt, s.leftAt)
        return counts ? [{ ...s, season }] : []
      })
      .sort((a, b) => b.season - a.season || (b.joinedAt ?? '').localeCompare(a.joinedAt ?? ''))
    const latest = played.at(0)?.team
    const places = played.flatMap((s) => source.finishes.get(s.team.id) ?? [])

    // Same rule as a profile's peak rank (loadPeakRank).
    const best = (otherRanks.get(profileId) ?? []).reduce<string | null>(
      (top, { rank }) => (rankValue(rank) > rankValue(top) ? rank : top),
      null
    )
    const rank = signupRanks.get(profileId)?.find((r) => parseRank(r.rank))?.rank ?? best

    return [
      {
        id: profileId,
        name,
        team: latest ? { name: latest.name, tag: latest.tag, logo: latest.logo } : null,
        teamIds: [...new Set(played.map((s) => s.team.id))],
        agents: topAgents(agentMaps.get(profileId) ?? []),
        rank: parseRank(rank) ? rankLabel(rank) : null,
        season: played.at(-1)?.season ?? null,
        acs: acs === null ? null : Math.round(acs),
        finish: places.length ? finishGroup(Math.min(...places)) : null,
      },
    ]
  })
}

/** Career maps and ACS from the "All Time" stats; the longer career wins if there are several. */
async function loadCareer(): Promise<ClueSource['career']> {
  const { data: batches, error } = await supabaseAdmin
    .from('stat_import_batches')
    .select('id, metadata')
    .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
    .not('metadata->source_season_batches', 'is', null)
  if (error) throw new Error(`Failed to load all-time stats: ${error.message}`)
  const ids = (batches ?? []).filter((b) => isAllTimeBatch(b.metadata)).map((b) => b.id as string)
  if (!ids.length) return []

  const rows = await fetchAllRowsByKey<{
    id: number
    profile_id: string
    games: number
    acs: number | null
  }>(() =>
    supabaseAdmin
      .from('rivals_group_stats')
      .select('id, profile_id, games, acs')
      .in('import_batch_id', ids)
      .not('profile_id', 'is', null)
      .gte('games', MIN_CAREER_MAPS)
  )
  const longest = new Map<string, ClueSource['career'][number]>()
  for (const row of rows) {
    if (row.games <= (longest.get(row.profile_id)?.maps ?? 0)) continue
    longest.set(row.profile_id, { profileId: row.profile_id, maps: row.games, acs: row.acs })
  }
  return [...longest.values()]
}

async function loadSeasons() {
  const { data, error } = await supabaseAdmin
    .from('seasons')
    .select('id, code, winner_team_id')
    .eq('kind', 'rivals')
  if (error) throw new Error(`Failed to load seasons: ${error.message}`)
  return (data ?? []).flatMap((s) => {
    const number = Number(/^rivals(\d+)$/i.exec(String(s.code).trim())?.[1])
    return number ? [{ id: s.id as string, number, finished: Boolean(s.winner_team_id) }] : []
  })
}

async function loadFinishes(seasonIds: string[]) {
  const finals = await Promise.all(seasonIds.map(loadSeasonFinalPlacements))
  return new Map(
    finals.flatMap((f) => Object.entries(f.placements).map(([id, p]) => [id, p.start] as const))
  )
}

type TeamRow = {
  id: string
  name: string
  tag: string | null
  logo_path: string | null
  approval_status: string | null
  season_id: string | null
}

async function loadStints(): Promise<ClueSource['stints']> {
  const queued = await loadQueuedTeams()
  const rows = await fetchAllRowsByKey<{
    id: number
    profile_id: string
    joined_at: string | null
    left_at: string | null
    teams: TeamRow | TeamRow[] | null
  }>(() =>
    supabaseAdmin
      .from('team_memberships')
      .select(
        'id, profile_id, joined_at, left_at, teams (id, name, tag, logo_path, approval_status, season_id)'
      )
      .not('profile_id', 'is', null)
  )
  return rows.flatMap((row) => {
    const team = Array.isArray(row.teams) ? row.teams[0] : row.teams
    if (!team) return []
    return {
      profileId: row.profile_id,
      joinedAt: row.joined_at,
      leftAt: row.left_at,
      team: {
        id: team.id,
        name: team.name,
        tag: team.tag,
        logo: getTeamLogoUrl(team),
        approved: team.approval_status === 'approved' && !queued.has(team.id),
        seasonId: team.season_id,
      },
    }
  })
}

/**
 * Agents per map, from match imports. Seasons 1 to 4 only have uploaded totals, whose agent
 * lists carry no map counts, so players who stopped before match imports have no top agent.
 */
async function loadAgentMaps(seasonIds: string[]): Promise<ClueSource['agentMaps']> {
  if (!seasonIds.length) return []
  const rows = await fetchAllRowsByKey<{ id: number; profile_id: string; agents: string }>(() =>
    supabaseAdmin
      .from('player_match_map_stats')
      .select('id, profile_id, agents, matches!inner (approval_status, season_id)')
      .eq('matches.approval_status', 'approved')
      .in('matches.season_id', seasonIds)
      .not('profile_id', 'is', null)
      .not('agents', 'is', null)
  )
  return rows.map((row) => ({ profileId: row.profile_id, agents: row.agents }))
}

async function loadSignupRanks(): Promise<Ranked[]> {
  const rows = await fetchAllRows<{ profile_id: string; peak_rank: string }>(() =>
    supabaseAdmin
      .from('player_signups')
      .select('profile_id, peak_rank')
      .not('peak_rank', 'is', null)
      .order('updated_at', { ascending: false })
      .order('id')
  )
  return rows.map((row) => ({ profileId: row.profile_id, rank: row.peak_rank }))
}

/** Ranks on stat rows, and the ones held on any of a player's accounts during a season. */
async function loadOtherRanks(): Promise<Ranked[]> {
  const [stats, accounts, seasonRanks] = await Promise.all([
    fetchAllRowsByKey<{ id: number; profile_id: string; league_rank: string }>(() =>
      supabaseAdmin
        .from('rivals_group_stats')
        .select('id, profile_id, league_rank')
        .not('profile_id', 'is', null)
        .not('league_rank', 'is', null)
    ),
    fetchAllRowsByKey<{ id: string; profile_id: string; puuid: string }>(() =>
      supabaseAdmin
        .from('riot_accounts')
        .select('id, profile_id, puuid')
        .not('profile_id', 'is', null)
        .not('puuid', 'is', null)
        .neq('status', 'rejected')
    ),
    fetchAllRows<{ puuid: string; rank: string }>(() =>
      supabaseAdmin
        .from('riot_season_ranks')
        .select('puuid, rank')
        .order('puuid')
        .order('season_id')
    ),
  ])
  const owners = new Map(accounts.map((a) => [a.puuid, a.profile_id]))
  return [
    ...stats.map((row) => ({ profileId: row.profile_id, rank: row.league_rank })),
    ...seasonRanks.flatMap(({ puuid, rank }) => {
      const profileId = owners.get(puuid)
      return profileId ? { profileId, rank } : []
    }),
  ]
}

export async function loadCluePlayers(): Promise<CluePlayer[]> {
  const [career, seasons] = await Promise.all([loadCareer(), loadSeasons()])
  if (!career.length) return []
  const [directory, stints, finishes, agentMaps, signupRanks, otherRanks] = await Promise.all([
    loadPlayerDirectory(career.map((c) => c.profileId)),
    loadStints(),
    loadFinishes(seasons.filter((s) => s.finished).map((s) => s.id)),
    loadAgentMaps(seasons.map((s) => s.id)),
    loadSignupRanks(),
    loadOtherRanks(),
  ])
  const names = new Map(
    [...directory.values()].flatMap((p) => {
      const name = p.display_name?.trim() || p.riot_name?.trim()
      return name ? [[p.profile_id, name] as const] : []
    })
  )
  return buildCluePlayers({
    career,
    names,
    seasons: new Map(seasons.map((s) => [s.id, s.number])),
    stints,
    finishes,
    agentMaps,
    signupRanks,
    otherRanks,
  })
}
