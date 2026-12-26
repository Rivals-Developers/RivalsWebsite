// What a captain compares subs and their own roster on: rank, rating, stats and agents.
import { error } from '@sveltejs/kit'
import { aggregateRows } from '#lib/server/compare/compute.ts'
import { loadPlayerGraph } from '#lib/server/compare/graph.ts'
import { topAgents } from '#lib/server/matches/preview.ts'
import { loadPlayerDirectory, type PlayerDirectoryEntry } from '#lib/server/players/directory.ts'
import { effectiveValue } from '#lib/server/signups/index.ts'
import { loadPerformanceForPlayers, loadScoringContext } from '#lib/server/signups/performance.ts'
import { isCalculatorOpen, type SignupSeason } from '#lib/server/signups/season.ts'
import { TEAM_LIMITS } from '#lib/server/signups/team-limits.ts'
import { isAllTimeBatch } from '#lib/server/stats/all-time.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { computePlayerScore, roundRating } from '#lib/signups/formula.ts'
import type { PlayerFacts, PlayerStats, RosterPlayer } from '#lib/subs-fit.ts'
import { highCapReason, isImmortalPeak, type TeamLimits } from '#lib/team-balance.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type Stats = Pick<PlayerFacts, 'season' | 'allTime' | 'agents' | 'mainAgent'>
const NO_STATS: Stats = { season: null, allTime: null, agents: [], mainAgent: null }

export type SeasonRules = {
  season: SignupSeason | null
  /** Null until the season's ratings are released. */
  limits: TeamLimits | null
}

export async function loadSeasonRules(now: Date): Promise<SeasonRules> {
  const { data, error: e } = await supabaseAdmin
    .from('seasons')
    .select('id, code, name, calculator_opens_at')
    .eq('is_active', true)
    .maybeSingle()
  if (e) throw error(500, 'Failed to load the season.')
  const season = data as SignupSeason | null
  return { season, limits: isCalculatorOpen(season, now.getTime()) ? TEAM_LIMITS : null }
}

/** Players missing from the directory are left out. Without `withStats`, stats come back empty. */
export async function loadPlayerFacts(
  profileIds: string[],
  { season, limits }: SeasonRules,
  { withStats }: { withStats: boolean }
): Promise<Map<string, PlayerFacts & { login: PlayerDirectoryEntry }>> {
  const ids = [...new Set(profileIds)]
  if (!ids.length) return new Map()
  const [directory, { data: signups, error: ge }, stats] = await Promise.all([
    loadPlayerDirectory(ids),
    supabaseAdmin
      .from('player_signups')
      .select(
        'profile_id, season_id, current_rank, peak_rank, computed_value, manual_adjustment, manual_value_override, high_cap_override'
      )
      .in('profile_id', ids)
      .eq('status', 'approved')
      .order('created_at', { ascending: false }),
    withStats ? loadStats(ids, season?.id ?? null) : null,
  ])
  if (ge) throw error(500, 'Failed to load player ranks.')
  const released = !!season && !!limits
  const [scoring, performance] = released
    ? await Promise.all([
        loadScoringContext(season.id, { directory }),
        loadPerformanceForPlayers(ids, season.id, directory),
      ])
    : [null, null]

  const facts = new Map<string, PlayerFacts & { login: PlayerDirectoryEntry }>()
  for (const [id, login] of directory) {
    // This season's signup if there is one, else the latest.
    const own = (signups ?? []).filter((s) => s.profile_id === id)
    const current = own.find((s) => s.season_id === season?.id)
    const signup = current ?? own[0]
    const score = computePlayerScore({
      currentRank: signup?.current_rank ?? null,
      peakRank: signup?.peak_rank ?? null,
      performance: performance?.get(id) ?? null,
      scale: scoring?.scale ?? null,
    })
    const approved = current ? effectiveValue(current) : null
    const estimate = approved === null && score.total !== null ? roundRating(score.total) : null
    facts.set(id, {
      login,
      name: login.display_name || login.riot_name || 'Player',
      riotId: login.riot_name ? [login.riot_name, login.riot_tag].filter(Boolean).join('#') : null,
      rank: signup?.current_rank ?? null,
      peakRank: signup?.peak_rank ?? null,
      oldRank: !!signup && !current,
      rating: released ? (approved ?? estimate) : null,
      estimated: released && estimate !== null,
      high:
        released &&
        highCapReason(signup?.peak_rank, score.performanceScore, current?.high_cap_override) !==
          null,
      immortal: released && isImmortalPeak(signup?.peak_rank),
      ...(stats?.get(id) ?? NO_STATS),
    })
  }
  return facts
}

/** The team's roster spots that can play, captain first, then by name. */
export async function loadRoster(
  teamId: string,
  rules: SeasonRules,
  options: { withStats: boolean }
): Promise<RosterPlayer[]> {
  const { data, error: e } = await supabaseAdmin
    .from('team_memberships')
    .select('id, profile_id, player_name, role')
    .eq('team_id', teamId)
    .eq('is_active', true)
    .is('left_at', null)
    .in('role', ['captain', 'player', 'substitute'])
  if (e) throw error(500, 'Failed to load your roster.')
  const spots = data ?? []
  const facts = await loadPlayerFacts(
    spots.flatMap((spot) => (spot.profile_id ? [spot.profile_id as string] : [])),
    rules,
    options
  )
  return spots
    .map((spot) => {
      const known = facts.get(spot.profile_id ?? '')
      const { login: _login, ...player } = known ?? { login: null, ...UNKNOWN }
      return {
        captain: spot.role === 'captain',
        player: {
          ...player,
          id: String(spot.id),
          profileId: known ? (spot.profile_id as string) : null,
          name: known?.name ?? (spot.player_name as string | null) ?? 'Player',
          // Everyone on a team has to have an approved rating, so an estimate won't do.
          rating: player.estimated ? null : player.rating,
          estimated: false,
        },
      }
    })
    .sort(
      (a, b) => Number(b.captain) - Number(a.captain) || a.player.name.localeCompare(b.player.name)
    )
    .map(({ player }) => player)
}

const UNKNOWN: PlayerFacts = {
  name: 'Player',
  riotId: null,
  rank: null,
  peakRank: null,
  oldRank: false,
  rating: null,
  estimated: false,
  high: false,
  immortal: false,
  ...NO_STATS,
}

/** This season from the played maps; all time from the site's own all-time totals. */
async function loadStats(ids: string[], seasonId: string | null): Promise<Map<string, Stats>> {
  const [graph, agentRows, allTime] = await Promise.all([
    loadPlayerGraph(ids),
    fetchAllRowsByKey<{
      id: number
      match_map_id: string
      profile_id: string
      agents: string | null
    }>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select('id, match_map_id, profile_id, agents')
        .in('profile_id', ids)
    ),
    loadAllTime(ids),
  ])
  const inSeason = new Set(graph.matches.filter((m) => m.season_id === seasonId).map((m) => m.id))
  const rows = graph.rows.filter((r) => inSeason.has(r.match_id))
  const maps = new Set(rows.map((r) => r.match_map_id))
  const agents = topAgents(agentRows.filter((r) => maps.has(r.match_map_id)))
  const everPlayed = topAgents(agentRows)
  return new Map(
    ids.map((id) => {
      const line = aggregateRows(rows.filter((r) => r.profile_id === id))
      return [
        id,
        {
          season: line && { acs: line.acs, kd: line.kd, maps: line.maps },
          allTime: allTime.get(id) ?? null,
          agents: agents.get(id) ?? [],
          mainAgent: (agents.get(id) ?? everPlayed.get(id))?.[0] ?? null,
        },
      ]
    })
  )
}

async function loadAllTime(ids: string[]): Promise<Map<string, PlayerStats>> {
  const { data: batches, error: be } = await supabaseAdmin
    .from('stat_import_batches')
    .select('id, metadata')
    .not('metadata->source_season_batches', 'is', null)
  if (be) throw error(500, 'Failed to load all-time stats.')
  const batchIds = (batches ?? []).filter((b) => isAllTimeBatch(b.metadata)).map((b) => b.id)
  if (!batchIds.length) return new Map()
  const { data, error: e } = await supabaseAdmin
    .from('rivals_group_stats')
    .select('profile_id, acs, kd, games')
    .in('import_batch_id', batchIds)
    .in('profile_id', ids)
  if (e) throw error(500, 'Failed to load all-time stats.')
  const totals = new Map<string, PlayerStats>()
  for (const row of data ?? []) {
    // All-time batches can overlap, so take the fullest line instead of adding them up.
    if ((row.games ?? 0) > (totals.get(row.profile_id)?.maps ?? 0))
      totals.set(row.profile_id, { acs: row.acs, kd: row.kd, maps: row.games })
  }
  return totals
}
