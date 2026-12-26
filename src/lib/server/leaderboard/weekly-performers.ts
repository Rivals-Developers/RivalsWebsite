import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { currentRiotIdsByPuuid, loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { leagueDayEnd, leagueWeekday } from '#lib/server/discord/embeds.ts'
import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'

/**
 * "Top performers" under the /leaderboard standings: the five best single-map
 * performances (by ACS) of one week of the running season's matches.
 *
 * A week runs on the weekly standings schedule: Monday to Monday on league
 * time, the day the Discord cron posts the standings (`postWeeklyStandings`).
 * Within the week the table is live — every imported match counts as soon as
 * it is in, like the standings numbers — and it starts over each Monday.
 */

const DAY_MS = 24 * 60 * 60 * 1000
const TOP_N = 5
/** Fewer rounds than this is a forfeit or remake, not a played map. */
const MIN_ROUNDS = 10

export type WeeklyStatRow = {
  match_id: string
  match_map_id: string
  profile_id: string | null
  team_id: string | null
  player_name: string | null
  puuid: string | null
  rounds: number | null
  acs: number | null
  adr: number | null
  kast_pct: number | null
  kills: number | null
  deaths: number | null
  assists: number | null
  fk: number | null
}

/** One player's line on one map. */
export type WeeklyPerformer = {
  /** The map plus the player: profile id, else `puuid:…` / `name:…`. */
  key: string
  profileId: string | null
  name: string
  avatarUrl: string | null
  team: { id: string; name: string; tag: string | null; logo_url: string | null } | null
  matchId: string
  mapName: string | null
  rounds: number
  acs: number
  kills: number
  deaths: number
  assists: number
  adr: number | null
  kast: number | null
  fk: number
}

export type WeeklyPerformers = {
  /** Epoch ms; the league week [from, to), Monday to Monday. */
  from: number
  to: number
  /** "Mon, Jan 5", the week's Monday on league time. */
  weekOf: string
  /** Best first; empty until a map with stats is played this week. */
  players: WeeklyPerformer[]
}

function playerKey(row: WeeklyStatRow): string | null {
  if (row.profile_id) return row.profile_id
  if (row.puuid) return `puuid:${row.puuid}`
  const name = row.player_name?.trim().toLowerCase()
  return name ? `name:${name}` : null
}

/** Midnight starting the league (Central) day that `at` falls on. */
function leagueDayStart(at: Date): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LEAGUE_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  // Noon UTC is the same calendar day on Central time, so the day before's end is this midnight.
  return leagueDayEnd(new Date(Date.UTC(get('year'), get('month') - 1, get('day') - 1, 12)))
}

/** The league week `now` is in: Monday midnight to the next, on league time. */
export function leagueWeek(now: Date) {
  const sinceMonday = (leagueWeekday(now) + 6) % 7
  const from = leagueDayStart(new Date(now.getTime() - sinceMonday * DAY_MS))
  const to = leagueDayStart(new Date(from.getTime() + 7 * DAY_MS + 12 * 60 * 60 * 1000))
  return { from: from.getTime(), to: to.getTime() }
}

/**
 * The week's best single-map lines by ACS, one per player (their best map), so
 * one big game counts without one player filling the table. Maps cut short
 * (a forfeit or remake) are left out.
 */
export function rankWeeklyPerformers<T extends WeeklyStatRow>(rows: T[], limit = TOP_N) {
  const best = new Map<string, T & { acs: number }>()
  for (const row of rows) {
    const key = playerKey(row)
    if (!key || row.acs == null || Number(row.rounds ?? 0) < MIN_ROUNDS) continue
    const current = best.get(key)
    if (!current || row.acs > current.acs) best.set(key, row as T & { acs: number })
  }
  return [...best.entries()]
    .map(([playerKey, row]) => ({ playerKey, row }))
    .sort((x, y) => y.row.acs - x.row.acs || Number(y.row.kills) - Number(x.row.kills))
    .slice(0, limit)
}

async function loadWeeklyPerformers(seasonId: string, now: Date): Promise<WeeklyPerformers> {
  const week = leagueWeek(now)
  const weekOf = new Date(week.from).toLocaleDateString('en-US', {
    timeZone: LEAGUE_TIME_ZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
  const empty: WeeklyPerformers = { ...week, weekOf, players: [] }

  type RankedRow = {
    playerKey: string
    row: WeeklyStatRow & { acs: number; map_name: string | null }
  }
  let ranked: RankedRow[]

  const { data: rpcRows, error: rpcError } = await supabaseAdmin.rpc('weekly_top_performers', {
    p_season_id: seasonId,
    p_from: new Date(week.from).toISOString(),
    p_to: new Date(week.to).toISOString(),
    p_limit: TOP_N,
  })

  if (!rpcError && Array.isArray(rpcRows)) {
    ranked = (
      rpcRows as Array<WeeklyStatRow & { player_key: string; acs: number; map_name: string | null }>
    ).map(({ player_key, ...row }) => ({ playerKey: player_key, row }))
  } else {
    // Fallback if the RPC migration hasn't landed yet during a deploy window.
    const { data: matches, error } = await supabaseAdmin
      .from('matches')
      .select('id, scheduled_at, ended_at')
      .eq('season_id', seasonId)
      .eq('status', 'completed')
      .eq('approval_status', 'approved')
    if (error) throw new Error(`Failed to load the season's matches: ${error.message}`)
    if (!matches?.length) return empty

    const timed = matches
      .map((m) => ({ id: m.id as string, at: Date.parse(m.scheduled_at ?? m.ended_at ?? '') }))
      .filter((m) => Number.isFinite(m.at))
    const matchIds = timed.filter((m) => m.at >= week.from && m.at < week.to).map((m) => m.id)
    if (matchIds.length === 0) return empty

    // A to-one join: an object at runtime, typed as either.
    type MapRel = { map_name: string | null }
    type Row = WeeklyStatRow & { id: number; match_maps: MapRel | MapRel[] | null }
    const rows = await fetchAllRowsByKey<Row>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select(
          'id, match_id, match_map_id, profile_id, team_id, player_name, puuid, rounds, acs, adr, kast_pct, kills, deaths, assists, fk, match_maps!inner (map_name, is_voided)'
        )
        .in('match_id', matchIds)
        .eq('match_maps.is_voided', false)
    )
    ranked = rankWeeklyPerformers(rows).map(({ playerKey, row }) => ({
      playerKey,
      row: {
        ...row,
        map_name:
          (Array.isArray(row.match_maps) ? row.match_maps[0] : row.match_maps)?.map_name ?? null,
      },
    }))
  }
  if (ranked.length === 0) return empty

  const profileIds = ranked.map((r) => r.row.profile_id).filter((id): id is string => !!id)
  const puuids = ranked
    .filter((r) => !r.row.profile_id && r.row.puuid)
    .map((r) => r.row.puuid as string)
  const teamIds = [...new Set(ranked.map((r) => r.row.team_id).filter((id): id is string => !!id))]
  const [directory, riotIds, teamsRes] = await Promise.all([
    loadPlayerDirectory(profileIds),
    currentRiotIdsByPuuid(puuids),
    teamIds.length
      ? supabaseAdmin.from('teams').select('id, name, tag, logo_path').in('id', teamIds)
      : Promise.resolve({
          data: [] as Array<{
            id: string
            name: string
            tag: string | null
            logo_path: string | null
          }>,
        }),
  ])
  const teams = new Map(
    (
      (teamsRes.data ?? []) as Array<{
        id: string
        name: string
        tag: string | null
        logo_path: string | null
      }>
    ).map((t) => [
      t.id,
      { id: t.id, name: t.name, tag: t.tag ?? null, logo_url: getTeamLogoUrl(t) },
    ])
  )

  const players: WeeklyPerformer[] = ranked.map(({ playerKey, row }) => {
    const entry = row.profile_id ? directory.get(row.profile_id) : undefined
    const riotName = row.puuid ? riotIds.get(row.puuid) : undefined
    const name =
      entry?.display_name ||
      entry?.riot_name ||
      riotName?.split('#')[0] ||
      row.player_name?.split('#')[0] ||
      'Unknown player'
    return {
      key: `${row.match_map_id}:${playerKey}`,
      profileId: row.profile_id,
      name,
      avatarUrl: entry?.avatar_url ?? null,
      team: row.team_id ? (teams.get(row.team_id) ?? null) : null,
      matchId: row.match_id,
      mapName: row.map_name ?? null,
      rounds: Number(row.rounds ?? 0),
      acs: row.acs,
      kills: Number(row.kills ?? 0),
      deaths: Number(row.deaths ?? 0),
      assists: Number(row.assists ?? 0),
      adr: row.adr,
      kast: row.kast_pct,
      fk: Number(row.fk ?? 0),
    }
  })

  return { ...empty, players }
}

/**
 * The top performers of the league week `at` falls in, read fresh. The Monday
 * standings post uses it for the week that just ended, so a game played on the
 * last day still gets its moment before the page starts the new week.
 */
export function loadLeagueWeekPerformers(seasonId: string, at: Date) {
  return loadWeeklyPerformers(seasonId, at)
}

/**
 * Shared across visitors for the cache's short TTL, so a newly imported match
 * shows within a minute, like the standings numbers. Null only on a failed load.
 */
export async function loadCurrentWeeklyPerformers(
  seasonId: string
): Promise<WeeklyPerformers | null> {
  try {
    return (await publicDataCache.wrap(`leaderboard:weekly-performers:${seasonId}`, () =>
      loadWeeklyPerformers(seasonId, new Date())
    )) as WeeklyPerformers
  } catch (err) {
    console.error('Failed to load weekly top performers:', err)
    return null
  }
}
