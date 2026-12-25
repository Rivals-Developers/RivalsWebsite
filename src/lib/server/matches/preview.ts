import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { loadTeamGraph } from '#lib/server/compare/graph.ts'
import {
  aggregateRows,
  compareTeams,
  type MatchGraph,
  type Record2,
} from '#lib/server/compare/compute.ts'
import { getValorantMapLookup, mapThumbFor } from '#lib/server/valorant/maps.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { teamVetoStats, type VetoStatsMatch } from '#lib/matches/vetoStats.ts'
import { resolveMapPool, resolveRetiredMaps } from '#lib/seasons/mapPool.ts'

/**
 * What a match page shows before the match is played: each team's recent
 * form, their earlier meetings, their record, picks and bans on each map of the
 * pool, and the players to watch. Team ids belong to one season, so all of it is this season.
 */

const FORM_LENGTH = 5
const PLAYERS_PER_TEAM = 3

export type PreviewResult = {
  matchId: string
  opponent: string
  won: boolean
  /** Series score from this team's side. */
  score: string
}

export type PreviewPlayer = {
  profileId: string
  name: string
  acs: number
  kd: number | null
  adr: number | null
  maps: number
  /** Most played first. */
  agents: string[]
}

/** How often a team picked and banned a map in its site vetoes. */
export type PreviewVeto = { picks: number; bans: number }

export type PreviewTeam = {
  /** Finished site vetoes behind the pick and ban counts. */
  vetoes: number
  /** Latest result first. */
  form: PreviewResult[]
  players: PreviewPlayer[]
}

export type MatchPreview = {
  a: PreviewTeam
  b: PreviewTeam
  /** Earlier meetings, latest first; scores read team A – team B. */
  meetings: Array<{ matchId: string; scheduledAt: string | null; scoreA: number; scoreB: number }>
  maps: Array<{
    map: string
    art: string | null
    a: Record2 & PreviewVeto
    b: Record2 & PreviewVeto
  }>
}

export type PreviewRosterSpot = {
  teamId: string
  profileId: string
  name: string
  agents?: string[]
}

export type PreviewInput = {
  matchId: string
  teamAId: string
  teamBId: string
  /** The maps that can be played; empty lists every map either team has played. */
  mapPool: string[]
  roster: PreviewRosterSpot[]
  teamNames: Map<string, string>
  vetoRuns?: Array<VetoStatsMatch & { id: string }>
  mapArt?: (map: string) => string | null
}

const AGENTS_PER_PLAYER = 3

/** Each player's most played agents; a map can list several, split by spaces. */
export function topAgents(
  rows: Array<{ profile_id: string | null; agents: string | null }>
): Map<string, string[]> {
  const counts = new Map<string, Map<string, number>>()
  for (const { profile_id, agents } of rows) {
    if (!profile_id) continue
    const own = counts.get(profile_id) ?? new Map<string, number>()
    for (const agent of new Set((agents ?? '').split(/\s+/).filter(Boolean)))
      own.set(agent, (own.get(agent) ?? 0) + 1)
    counts.set(profile_id, own)
  }
  return new Map(
    [...counts].map(([id, own]) => [
      id,
      [...own]
        .sort((x, y) => y[1] - x[1])
        .slice(0, AGENTS_PER_PLAYER)
        .map(([agent]) => agent),
    ])
  )
}

/** Null when neither team has played yet, as there is nothing to preview. */
export function buildMatchPreview(graph: MatchGraph, input: PreviewInput): MatchPreview | null {
  const { teamAId, teamBId } = input
  const matches = graph.matches.filter((m) => m.id !== input.matchId)
  const { summaries, pairs } = compareTeams([teamAId, teamBId], { ...graph, matches })
  const [a, b] = summaries
  const pair = pairs[0]
  if (!a || !b || !pair) return null

  const time = (iso: string | null) => (iso ? new Date(iso).getTime() : 0)
  const latestFirst = [...matches].sort((x, y) => time(y.scheduled_at) - time(x.scheduled_at))

  const form = (teamId: string): PreviewResult[] =>
    latestFirst
      .filter((m) => m.winner_team_id && (m.team_a_id === teamId || m.team_b_id === teamId))
      .slice(0, FORM_LENGTH)
      .map((m) => {
        const isA = m.team_a_id === teamId
        const [own, other] = isA
          ? [m.team_a_score, m.team_b_score]
          : [m.team_b_score, m.team_a_score]
        return {
          matchId: m.id,
          opponent: input.teamNames.get(isA ? m.team_b_id : m.team_a_id) ?? 'Unknown team',
          won: m.winner_team_id === teamId,
          score: `${own}–${other}`,
        }
      })

  const players = (teamId: string): PreviewPlayer[] => {
    const rows = graph.rows.filter((r) => r.team_id === teamId && r.match_id !== input.matchId)
    const lines = input.roster
      .filter((spot) => spot.teamId === teamId)
      .flatMap((spot) => {
        const line = aggregateRows(rows.filter((r) => r.profile_id === spot.profileId))
        if (line?.acs == null) return []
        return [
          {
            profileId: spot.profileId,
            name: spot.name,
            acs: line.acs,
            kd: line.kd,
            adr: line.adr,
            agents: spot.agents ?? [],
            maps: line.maps,
          },
        ]
      })
    // One good map shouldn't top someone who has played all season.
    const most = Math.max(0, ...lines.map((l) => l.maps))
    return lines
      .filter((l) => l.maps * 3 >= most)
      .sort((x, y) => y.acs - x.acs)
      .slice(0, PLAYERS_PER_TEAM)
  }

  // The same counts as the team pages, without this match's own veto.
  const vetoRuns = (input.vetoRuns ?? []).filter((m) => m.id !== input.matchId)
  const vetoStats = new Map(
    [teamAId, teamBId].map((id) => [id, teamVetoStats(id, vetoRuns, [])] as const)
  )

  const team = (summary: typeof a): PreviewTeam => ({
    vetoes: vetoStats.get(summary.teamId)?.vetoes ?? 0,
    form: form(summary.teamId),
    players: players(summary.teamId),
  })
  const teamA = team(a)
  const teamB = team(b)
  if (!teamA.form.length && !teamB.form.length) return null

  const key = (name: string) => name.trim().toLowerCase()
  const onMap = (summary: typeof a, map: string): Record2 & PreviewVeto => {
    const entry = summary.mapPool.find((m) => key(m.map) === key(map))
    const veto = vetoStats.get(summary.teamId)?.maps.find((m) => key(m.map) === key(map))
    return {
      won: entry?.won ?? 0,
      lost: entry ? entry.played - entry.won : 0,
      picks: veto?.picks ?? 0,
      bans: veto?.bans ?? 0,
    }
  }
  const played = [...new Map([...a.mapPool, ...b.mapPool].map((m) => [key(m.map), m.map])).values()]
  const maps = (input.mapPool.length ? input.mapPool : played)
    .map((map) => ({ map, art: input.mapArt?.(map) ?? null, a: onMap(a, map), b: onMap(b, map) }))
    .sort((x, y) => x.map.localeCompare(y.map))

  return {
    a: teamA,
    b: teamB,
    meetings: pair.meetings.map(({ matchId, scheduledAt, scoreA, scoreB }) => ({
      matchId,
      scheduledAt,
      scoreA,
      scoreB,
    })),
    maps,
  }
}

export async function loadMatchPreview(match: {
  id: string
  season_id: string | null
  team_a_id: string | null
  team_b_id: string | null
}): Promise<MatchPreview | null> {
  const { team_a_id: teamAId, team_b_id: teamBId } = match
  if (!teamAId || !teamBId) return null

  const teamIds = `(${teamAId},${teamBId})`
  const [graph, rosterRes, seasonRes, vetoRes, mapLookup, seasonTeams] = await Promise.all([
    loadTeamGraph([teamAId, teamBId]),
    supabaseAdmin
      .from('team_memberships')
      .select('team_id, profile_id, player_name, profiles (display_name)')
      .in('team_id', [teamAId, teamBId])
      .eq('is_active', true)
      .is('left_at', null)
      .not('profile_id', 'is', null),
    match.season_id
      ? supabaseAdmin.from('seasons').select('metadata').eq('id', match.season_id).maybeSingle()
      : { data: null, error: null },
    supabaseAdmin
      .from('matches')
      .select('id, team_a_id, team_b_id, veto_run')
      .eq('approval_status', 'approved')
      .neq('status', 'cancelled')
      .not('veto_run', 'is', null)
      .or(`team_a_id.in.${teamIds},team_b_id.in.${teamIds}`),
    getValorantMapLookup(),
    match.season_id
      ? supabaseAdmin.from('teams').select('id, name').eq('season_id', match.season_id)
      : { data: null, error: null },
  ])
  if (rosterRes.error) throw new Error(`Failed to load rosters: ${rosterRes.error.message}`)
  if (seasonRes.error) throw new Error(`Failed to load the map pool: ${seasonRes.error.message}`)

  if (vetoRes.error) throw new Error(`Failed to load vetoes: ${vetoRes.error.message}`)
  if (seasonTeams.error) throw new Error(`Failed to load teams: ${seasonTeams.error.message}`)
  const agents = topAgents(graph.agents)

  const opponentIds = new Set<string>([teamAId, teamBId])
  for (const m of graph.matches) {
    const sides = [m.team_a_id, m.team_b_id]
    if (sides.includes(teamAId) || sides.includes(teamBId))
      for (const id of sides) opponentIds.add(id)
  }
  const teamNames = new Map((seasonTeams.data ?? []).map((t) => [t.id as string, t.name as string]))
  // Opponents are this season's teams; look up any that are not.
  const others = await loadTeamsById([...opponentIds].filter((id) => !teamNames.has(id)))
  for (const team of others.values()) teamNames.set(team.id, team.name)

  const metadata = (seasonRes.data?.metadata ?? null) as Record<string, unknown> | null
  const retired = new Set(resolveRetiredMaps(metadata).map((m) => m.toLowerCase()))
  // A player can hold two open spots on a team (captain and player).
  const roster = new Map<string, PreviewRosterSpot>()
  for (const row of rosterRes.data ?? []) {
    const profile = [row.profiles].flat()[0] as { display_name: string | null } | undefined
    roster.set(`${row.team_id}:${row.profile_id}`, {
      teamId: row.team_id as string,
      profileId: row.profile_id as string,
      name: profile?.display_name ?? (row.player_name as string | null) ?? 'Unknown player',
      agents: agents.get(row.profile_id as string),
    })
  }

  return buildMatchPreview(graph, {
    matchId: match.id,
    teamAId,
    teamBId,
    mapPool: resolveMapPool(metadata).filter((m) => !retired.has(m.toLowerCase())),
    roster: [...roster.values()],
    teamNames,
    vetoRuns: vetoRes.data ?? [],
    mapArt: (map) => mapThumbFor(mapLookup, map),
  })
}
