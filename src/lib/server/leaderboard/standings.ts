import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { safeNumber } from '#lib/server/parse.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { getSeasonSeeds, type SeedMap } from '#lib/server/seasons/seeds.ts'
import { COMPUTED_SOURCE, pickStandingsBatch } from '#lib/server/leaderboard/batch.ts'
import { loadSeasonBracket, type SeasonBracket } from '#lib/server/seasons/bracket.ts'
import {
  EMPTY_STANDINGS_CONFIG,
  sanitizeStandingsConfig,
  type StandingsConfig,
} from '#lib/seasons/standingsZones.ts'
import {
  DEFAULT_GROUP_NAMES,
  groupOrder,
  seasonGroupNames,
  teamGroup,
} from '#lib/seasons/groups.ts'

type EntryRow = {
  team_id: string
  rank: number | null
  points: number | null
  matches_played: number | null
  wins: number | null
  losses: number | null
  map_wins: number | null
  map_losses: number | null
  round_wins: number | null
  round_losses: number | null
  round_diff: number | null
  metadata: Record<string, unknown> | null
}

export type StandingsRow = {
  id: string
  name: string
  tag: string | null
  logo_url: string | null
  org: string | null
  /** Folded during the season; listed, but never ranked. */
  disbanded: boolean
  /** The team's regular-season group; null when the season has none. */
  group: string | null
  /** Null when the team has no entry in the current standings. */
  stats: {
    /** Null before the season's first import, when nothing is ranked yet. */
    rank: number | null
    /** Half points included; teams rank on the whole part. */
    points: number
    /** In-group series only, as are the maps and rounds below. */
    series_played: number
    series_wins: number
    series_losses: number
    maps_played: number
    map_wins: number
    map_losses: number
    /** Null when the batch did not record rounds won/lost (CSV imports). */
    round_wins: number | null
    round_losses: number | null
    round_diff: number
    /** Out-of-group series; null when the standings did not record them (CSV imports). */
    oog_wins: number | null
    oog_losses: number | null
    oog_points: number | null
  } | null
}

/** A team the season has, but the standings have not recorded a result for. */
const ZEROED_STATS: NonNullable<StandingsRow['stats']> = {
  rank: null,
  points: 0,
  series_played: 0,
  series_wins: 0,
  series_losses: 0,
  maps_played: 0,
  map_wins: 0,
  map_losses: 0,
  round_wins: 0,
  round_losses: 0,
  round_diff: 0,
  oog_wins: 0,
  oog_losses: 0,
  oog_points: 0,
}

/** The calculated standings keep half points and the out-of-group record in metadata. */
function computedExtras(entry: EntryRow) {
  const meta = entry.metadata ?? {}
  const has = (key: string) => typeof meta[key] === 'number'
  return {
    points: has('points_exact') ? (meta.points_exact as number) : safeNumber(entry.points),
    oog_wins: has('oog_wins') ? (meta.oog_wins as number) : null,
    oog_losses: has('oog_losses') ? (meta.oog_losses as number) : null,
    oog_points: has('oog_points') ? (meta.oog_points as number) : null,
  }
}

/**
 * Rounds won and lost. CSV imports only carry the differential and store both
 * as 0, so a 0–0 record next to a non-zero differential means "not recorded".
 */
function roundRecord(entry: EntryRow) {
  const wins = safeNumber(entry.round_wins)
  const losses = safeNumber(entry.round_losses)
  const unrecorded = wins === 0 && losses === 0 && safeNumber(entry.round_diff) !== 0
  return {
    round_wins: unrecorded ? null : wins,
    round_losses: unrecorded ? null : losses,
  }
}

type BatchRow = {
  id: string
  display_name: string | null
  source_filename: string | null
  metadata: Record<string, unknown> | null
}

/**
 * The running season's current standings batch: the table calculated from its
 * matches, falling back to the newest applied import (see `pickStandingsBatch`).
 *
 * Which season a batch belongs to is decided by the season of the teams in it,
 * not by `stat_import_batches.season_id` — that column is NULL on the Google
 * Sheets imports, which are the most recent standings there are. Recency alone
 * is worse: between seasons it kept the previous season's final table on the
 * page as if it were the current standings. Past seasons keep their tables on
 * their own event pages.
 */
async function loadBatchById(batchId: string): Promise<BatchRow | null> {
  const { data } = await supabaseAdmin
    .from('stat_import_batches')
    .select('id, display_name, source_filename, created_at, metadata')
    .eq('id', batchId)
    .maybeSingle()
  return (data as BatchRow | null) ?? null
}

async function loadCurrentBatch(activeSeasonId: string | null): Promise<BatchRow | null> {
  if (!activeSeasonId) return null

  const { data: seasonEntries } = await supabaseAdmin
    .from('leaderboard_entries')
    .select('import_batch_id, teams:teams!leaderboard_entries_team_id_fkey!inner (season_id)')
    .eq('teams.season_id', activeSeasonId)
    .not('import_batch_id', 'is', null)

  const candidateIds = Array.from(
    new Set((seasonEntries ?? []).map((entry) => entry.import_batch_id as string))
  )
  if (candidateIds.length === 0) return null

  const { data: batches } = await supabaseAdmin
    .from('stat_import_batches')
    .select('id, display_name, source_filename, created_at, metadata')
    .in('id', candidateIds)
    .filter('metadata->>import_type', 'eq', 'leaderboard_entries')
    .eq('status', 'applied')
    .order('created_at', { ascending: false })

  return pickStandingsBatch((batches ?? []) as BatchRow[])
}

/** Team id -> rank, as announced in the last weekly standings post. */
export type AnnouncedRanks = Record<string, number>

/**
 * Keep the table in the order of the last weekly standings announcement while
 * the stats stay live: a result reshuffles the page only once Discord has
 * announced it. Within each group, teams the announcement ranked come first in
 * its order, then teams ranked since (by their live rank), then unranked ones
 * alphabetically. Ranks are renumbered to match the order shown.
 *
 * Without an announcement for the season (none sent yet, or Discord not set
 * up), the live order stands.
 */
export function applyAnnouncedOrder(
  rows: StandingsRow[],
  groups: string[],
  announced: AnnouncedRanks | null
): StandingsRow[] {
  if (!announced) return rows
  const key = (row: StandingsRow): [number, number, number] => {
    const live = row.stats?.rank
    if (live == null) return [2, 0, 0]
    const frozen = announced[row.id]
    return typeof frozen === 'number' ? [0, frozen, live] : [1, live, 0]
  }
  const sorted = rows
    .map((row) => ({ ...row, stats: row.stats ? { ...row.stats } : null }))
    .sort((a, b) => {
      const ag = groupOrder(a.group, groups)
      const bg = groupOrder(b.group, groups)
      if (ag !== bg) return ag - bg
      const ak = key(a)
      const bk = key(b)
      for (let i = 0; i < 3; i++) if (ak[i] !== bk[i]) return ak[i] - bk[i]
      return a.name.localeCompare(b.name)
    })
  const next = new Map<string | null, number>()
  for (const row of sorted) {
    if (row.stats?.rank == null) continue
    const group = groups.length > 0 ? row.group : null
    const rank = (next.get(group) ?? 0) + 1
    next.set(group, rank)
    row.stats.rank = rank
  }
  return sorted
}

/** The season's last announced order, or null when none has been posted. */
async function loadAnnouncedRanks(seasonId: string): Promise<AnnouncedRanks | null> {
  const { data, error } = await supabaseAdmin
    .from('leaderboard_announced_order')
    .select('ranks')
    .eq('season_id', seasonId)
    .maybeSingle()
  if (error) {
    console.error('Failed to load the announced leaderboard order:', error)
    return null
  }
  return (data?.ranks as AnnouncedRanks | null) ?? null
}

/** Record the order just announced in Discord; the page follows it from now on. */
export async function saveAnnouncedOrder(seasonId: string, rows: StandingsRow[]) {
  const ranks: AnnouncedRanks = {}
  for (const row of rows) if (row.stats?.rank != null) ranks[row.id] = row.stats.rank
  const { error } = await supabaseAdmin
    .from('leaderboard_announced_order')
    .upsert(
      { season_id: seasonId, ranks, announced_at: new Date().toISOString() },
      { onConflict: 'season_id' }
    )
  if (error) console.error('Failed to save the announced leaderboard order:', error)
  publicDataCache.delete('leaderboard:standings')
}

/**
 * The current standings as the public pages show them — live stats in the
 * order of the last weekly announcement — shared across visitors for a while.
 */
export function loadCurrentStandings() {
  return publicDataCache.wrap('leaderboard:standings', async () => {
    const standings = await loadStandings()
    // Between seasons, and until the season's teams are placed in groups, the
    // page shows the season's format with empty slots. Groups are picked
    // outside the site and entered by hand, so newly approved teams never fill
    // a slot on their own. With no season set up, the last finished season's
    // final table shows instead of nothing.
    const awaitingGroups = standings.batch == null && !standings.rows.some((r) => r.group != null)
    if (!standings.season?.id || standings.rows.length === 0 || awaitingGroups) {
      const upcoming = await loadUpcomingFormat()
      if (upcoming) return upcoming
      const archived = await loadLastFinishedStandings()
      if (archived) return archived
    }
    if (!standings.season?.id) return { ...standings, archived: null, upcoming: null }
    const announced = await loadAnnouncedRanks(standings.season.id)
    // `groups` is only the groups with teams; ordering needs the season's list,
    // which matches it for every team that has a group.
    return {
      ...standings,
      rows: applyAnnouncedOrder(standings.rows, standings.groups, announced),
      archived: null,
      upcoming: null,
    }
  }) as Promise<CurrentStandings>
}

/** Standings as the public pages show them; `archived` is set for a past season's final table. */
export type CurrentStandings = Awaited<ReturnType<typeof loadStandings>> & {
  archived: {
    /** The season taking signups or starting next, for the "starts on" note. */
    nextSeason: { name: string; startsOn: string | null } | null
  } | null
  /**
   * Set before a season's teams are in: the table is the season's format with
   * empty slots (`groups` lists every group, `rows` is empty).
   */
  upcoming: {
    startsOn: string | null
    /** Empty slots drawn in each group's table. */
    slotsPerGroup: number
  } | null
}

/** Teams a Rivals season fields; the empty preview splits them across its groups. */
const UPCOMING_TEAM_COUNT = 16

/**
 * The next Rivals season's format — its groups, each with empty slots — for
 * the stretch between seasons. That is the active season before any of its
 * teams are approved, else the next season to start. Groups come from the
 * season's settings, falling back to the default two until an admin sets them.
 */
async function loadUpcomingFormat(): Promise<CurrentStandings | null> {
  const today = new Date().toISOString().slice(0, 10)
  const select = 'id, name, starts_on, metadata'
  const { data: active } = await supabaseAdmin
    .from('seasons')
    .select(select)
    .eq('kind', 'rivals')
    .eq('is_active', true)
    .maybeSingle()
  const season =
    active ??
    (
      await supabaseAdmin
        .from('seasons')
        .select(select)
        .eq('kind', 'rivals')
        .gt('starts_on', today)
        .order('starts_on', { ascending: true })
        .limit(1)
        .maybeSingle()
    ).data
  if (!season?.id) return null

  const named = seasonGroupNames(season.metadata)
  const groups = named.length > 0 ? named : DEFAULT_GROUP_NAMES
  return {
    rows: [],
    groups,
    seeds: {},
    zones: EMPTY_STANDINGS_CONFIG as StandingsConfig,
    bracket: null,
    // Shaped like a calculated table, which is what the season will publish.
    season: {
      id: season.id as string,
      name: (season.name as string | null) ?? null,
      showPoints: true,
      showOutOfGroup: true,
    },
    batch: null,
    archived: null,
    upcoming: {
      startsOn: (season.starts_on as string | null) ?? null,
      slotsPerGroup: Math.ceil(UPCOMING_TEAM_COUNT / groups.length),
    },
  }
}

/**
 * The most recently finished Rivals season's final standings, in final rank
 * order (not the last weekly announcement, which can predate the finals).
 */
async function loadLastFinishedStandings(): Promise<CurrentStandings | null> {
  const today = new Date().toISOString().slice(0, 10)
  const [{ data: last }, { data: next }] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select('code, final_leaderboard_batch_id')
      .eq('kind', 'rivals')
      .lte('ends_on', today)
      .order('ends_on', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabaseAdmin
      .from('seasons')
      .select('name, starts_on')
      .eq('kind', 'rivals')
      .gt('starts_on', today)
      .order('starts_on', { ascending: true })
      .limit(1)
      .maybeSingle(),
  ])
  if (!last?.code) return null
  // The season's official final table, as its event page shows it; without one,
  // the same import the leaderboard would have picked during the season.
  const standings = await loadStandings(last.code, {
    batchId: (last.final_leaderboard_batch_id as string | null) ?? null,
  })
  if (standings.rows.length === 0) return null
  return {
    ...standings,
    upcoming: null,
    archived: {
      nextSeason: next?.name
        ? { name: next.name as string, startsOn: (next.starts_on as string | null) ?? null }
        : null,
    },
  }
}

/**
 * Standings plus the season's team directory. These were two pages that showed
 * overlapping data; a team the season has appears whether or not the standings
 * have recorded a result for it yet.
 *
 * The whole page belongs to the running season. Between seasons there is
 * nothing current to show — not the last season's table and not its teams —
 * and the page says so instead. Past seasons keep their standings and rosters
 * on their own event pages.
 */
export async function loadStandings(
  seasonCode?: string,
  /** A specific standings import, such as a finished season's official final table. */
  options: { batchId?: string | null } = {}
) {
  // Another season's table on request (the preview card's dev check); the
  // running season otherwise.
  const seasonQuery = supabaseAdmin.from('seasons').select('id, name, kind, metadata')
  const { data: activeSeason } = await (
    seasonCode ? seasonQuery.eq('code', seasonCode) : seasonQuery.eq('is_active', true)
  ).maybeSingle()

  const activeSeasonId = (activeSeason?.id as string | undefined) ?? null

  if (!activeSeasonId) {
    return {
      rows: [] as StandingsRow[],
      groups: [] as string[],
      seeds: {} as SeedMap,
      season: null,
      batch: null,
      zones: EMPTY_STANDINGS_CONFIG as StandingsConfig,
      bracket: null as SeasonBracket | null,
    }
  }

  // Playoff zones and stage are entered by hand per event; see standingsZones.
  const zones = sanitizeStandingsConfig(
    (activeSeason?.metadata as Record<string, unknown> | null)?.standings
  )
  const seasonGroups = seasonGroupNames(activeSeason?.metadata)

  // The batch, the team directory and the bracket seeds are independent of one
  // another; only the entries query needs to wait on them.
  const [batch, { data: teams }, seeds, bracket] = await Promise.all([
    options.batchId ? loadBatchById(options.batchId) : loadCurrentBatch(activeSeasonId),
    supabaseAdmin
      .from('teams')
      .select('id, name, tag, logo_path, status, metadata')
      .eq('season_id', activeSeasonId)
      .eq('approval_status', 'approved')
      .order('name', { ascending: true }),
    // Seeds come from the active season's bracket, matching the team list.
    getSeasonSeeds(activeSeasonId),
    // Drawn whenever the season has a published bracket pick'em.
    loadSeasonBracket(activeSeasonId),
  ])

  const teamIds = (teams ?? []).map((t) => t.id)

  const { data: entries } =
    batch && teamIds.length > 0
      ? await supabaseAdmin
          .from('leaderboard_entries')
          .select(
            'team_id, rank, points, matches_played, wins, losses, map_wins, map_losses, round_wins, round_losses, round_diff, metadata'
          )
          .eq('import_batch_id', batch.id)
          .in('team_id', teamIds)
      : { data: [] as EntryRow[] }

  const entryByTeam = new Map<string, EntryRow>()
  for (const entry of (entries ?? []) as EntryRow[]) entryByTeam.set(entry.team_id, entry)

  const rows: StandingsRow[] = (teams ?? []).map((team) => {
    const disbanded = team.status === 'disbanded'
    // A disbanded team is never ranked, even if an older import listed it.
    const entry = disbanded ? undefined : entryByTeam.get(team.id)
    return {
      id: team.id,
      name: team.name,
      tag: team.tag ?? null,
      logo_url: getTeamLogoUrl(team),
      org: (team.metadata as Record<string, unknown> | null)?.org
        ? String((team.metadata as Record<string, unknown>).org)
        : null,
      disbanded,
      group: teamGroup(team.metadata, seasonGroups),
      stats: entry
        ? {
            rank: safeNumber(entry.rank),
            series_played: safeNumber(entry.matches_played),
            series_wins: safeNumber(entry.wins),
            series_losses: safeNumber(entry.losses),
            maps_played: safeNumber(entry.map_wins) + safeNumber(entry.map_losses),
            map_wins: safeNumber(entry.map_wins),
            map_losses: safeNumber(entry.map_losses),
            ...roundRecord(entry),
            round_diff: safeNumber(entry.round_diff),
            ...computedExtras(entry),
          }
        : /*
           * Before the season's first import there is nothing to be outside of,
           * so every team joins the table at zero rather than being listed as
           * missing from standings that do not exist yet. Once an import lands,
           * a team absent from it really is outside the standings.
           */
          batch || disbanded
          ? null
          : ZEROED_STATS,
    }
  })

  // Group by group, then ranked teams in rank order, then unranked alphabetically.
  rows.sort((a, b) => {
    const ag = groupOrder(a.group, seasonGroups)
    const bg = groupOrder(b.group, seasonGroups)
    if (ag !== bg) return ag - bg
    const ar = a.stats?.rank || Number.MAX_SAFE_INTEGER
    const br = b.stats?.rank || Number.MAX_SAFE_INTEGER
    if (ar !== br) return ar - br
    return a.name.localeCompare(b.name)
  })

  // Ranks restart in each group. Calculated standings already store them that
  // way; a CSV import (or a table published before the groups were set) ranks
  // the whole season, so the stored order is renumbered within each group.
  if (seasonGroups.length > 0) {
    const next = new Map<string | null, number>()
    for (const row of rows) {
      if (row.stats?.rank == null) continue
      const rank = (next.get(row.group) ?? 0) + 1
      next.set(row.group, rank)
      row.stats.rank = rank
    }
  }

  const isComputed = (batch?.metadata as Record<string, unknown> | null)?.source === COMPUTED_SOURCE

  // Only groups that have teams get a table; ungrouped teams get one last.
  const groups = seasonGroups.filter((g) => rows.some((r) => r.group === g))

  return {
    rows,
    groups,
    seeds,
    zones,
    bracket,
    season: {
      id: activeSeasonId,
      name: (activeSeason?.name as string | undefined) ?? null,
      // Calculated standings always carry points; a CSV import for a Rivals
      // season has none to show.
      showPoints: activeSeason?.kind === 'external' || isComputed,
      // The calculated table records out-of-group games separately.
      showOutOfGroup: isComputed,
    },
    batch: batch
      ? {
          display_name:
            (batch.metadata as Record<string, unknown> | null)?.display_name ??
            batch.display_name ??
            batch.source_filename,
          as_of_date: (batch.metadata as Record<string, unknown> | null)?.as_of_date ?? null,
        }
      : null,
  }
}
