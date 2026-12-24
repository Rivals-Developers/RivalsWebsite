import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  type AdminAwardResolution,
  parseMapNotes,
  parseOptionalUuid,
  resolveAdminAwardForfeit,
  winnerFromMapSeriesScore,
} from '#lib/server/imports/matchImportForfeit.ts'
import {
  buildProfileMatcher,
  buildTeamMatcher,
  getApprovedTeamsForImports,
  getProfilesForImports,
  getRiotAccountsForImports,
  parseMatchCsvDate,
  rebuildPlayerMatchStats,
} from '#lib/server/imports/matching.ts'
import { applyMatchStatReassignments } from '#lib/server/matches/reassignments.ts'
import { loadRosterTimeline, matchRosterTime } from '#lib/server/matches/subs.ts'
import { refreshDerivedDataForMatch } from '#lib/server/matches/refresh-derived.ts'
import { inBackground, postMatchResult } from '#lib/server/discord/announce.ts'
import { resolveTargetSeasonId } from '#lib/server/seasons/resolve.ts'
import { MATCH_STAGES, normalizeSectionKey, type SectionKey } from '#lib/stats/sections.ts'

type PlayerRowInput = {
  player_name?: unknown
  agents?: unknown
  side?: unknown
  profile_id?: unknown
  acs?: unknown
  kills?: unknown
  deaths?: unknown
  assists?: unknown
  kd?: unknown
  adr?: unknown
  kast_pct?: unknown
  fk?: unknown
  fd?: unknown
  hs_pct?: unknown
  plants?: unknown
  defuses?: unknown
  econ_rating?: unknown
  /**
   * Only the Riot match import supplies these; a CSV has no way to know them.
   * They stay null rather than zero for CSV rows, so "not recorded" reads
   * differently from "never got a multikill".
   */
  mk_2k?: unknown
  mk_3k?: unknown
  mk_4k?: unknown
  mk_5k?: unknown
  mk_6k?: unknown
  mk_7k?: unknown
  clutches_won?: unknown
  clutches_attempted?: unknown
  metadata?: unknown
}

type MapInput = {
  sourceFilename?: unknown
  mapName?: unknown
  scheduledAt?: unknown
  teamAName?: unknown
  teamBName?: unknown
  teamARounds?: unknown
  teamBRounds?: unknown
  displayName?: unknown
  playerRows?: unknown
  /**
   * A forfeited map has a score but never happened — there is no game id and no
   * scoreboard. It carries no player rows, contributes its result to the series
   * score, and records who forfeited so the match page can label it.
   */
  isForfeit?: unknown
  forfeitLabel?: unknown
}

type MatchRow = {
  id: string
  best_of: number
  team_a_id: string
  team_b_id: string
  metadata: Record<string, unknown> | null
  status: string | null
  scheduled_at: string | null
}

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Pull the Riot PUUID out of a player row's metadata, if the source carried one. */
function puuidFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null
  const puuid = (metadata as Record<string, unknown>).puuid
  return typeof puuid === 'string' && puuid.trim() ? puuid.trim() : null
}

/**
 * The competition stage the admin filed the import under (regular season,
 * playoffs, …). It is required: the stage decides whether the match counts
 * toward the standings and which stat batches it feeds, so an unfiled import
 * would silently land in the wrong place. Anything that isn't a match stage is
 * rejected rather than silently dropped.
 */
function parseImportStage(value: unknown): SectionKey {
  const key = normalizeSectionKey(value)
  if (!key || !MATCH_STAGES.some((s) => s.key === key)) {
    throw error(400, `Select a stage — one of ${MATCH_STAGES.map((s) => s.key).join(', ')}`)
  }
  return key
}

function parseInteger(value: unknown, fieldName: string) {
  const n = Number(value)
  if (!Number.isInteger(n)) throw error(400, `${fieldName} must be an integer`)
  return n
}

/**
 * For stats only some import sources can supply. Absent stays absent — writing
 * 0 would claim a CSV-imported map recorded no aces, rather than that nobody
 * counted them.
 */
function optionalInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isInteger(n) ? n : null
}

// Timezone tolerance for matching a sheet series against an existing match.
// Sheet series timestamps and DB scheduled_at values can land on different UTC
// calendar days for the same real-world match (e.g. an evening series recorded
// in a US timezone rolls past midnight UTC), so we widen the search window and
// pick the nearest candidate rather than requiring an exact UTC-day overlap.
export const MATCH_RESOLUTION_WINDOW_MS = 48 * 60 * 60 * 1000

export function resolutionWindow(isoString: string) {
  const anchor = new Date(isoString).getTime()
  return {
    start: new Date(anchor - MATCH_RESOLUTION_WINDOW_MS).toISOString(),
    end: new Date(anchor + MATCH_RESOLUTION_WINDOW_MS).toISOString(),
  }
}

// Given the candidate matches returned for a team pair inside the resolution
// window, pick the one that best represents this series. We prefer a match on
// the same UTC calendar day (the historical exact-match behaviour), and
// otherwise fall back to the nearest match by scheduled_at. Choosing the
// nearest candidate keeps genuine rematches (e.g. double round-robin,
// playoffs) that fall outside the window as separate matches, while still
// collapsing a single series whose timestamp drifted across midnight.
export function pickNearestMatch<T extends { scheduled_at: string | null }>(
  candidates: T[],
  scheduledAt: string
): T | null {
  if (candidates.length === 0) return null

  const anchor = new Date(scheduledAt).getTime()
  const anchorDay = scheduledAt.slice(0, 10)

  const sameDay = candidates.filter((row) => (row.scheduled_at ?? '').slice(0, 10) === anchorDay)
  const pool = sameDay.length > 0 ? sameDay : candidates

  return pool.reduce((nearest, row) => {
    if (!row.scheduled_at) return nearest
    if (!nearest.scheduled_at) return row
    const rowDelta = Math.abs(new Date(row.scheduled_at).getTime() - anchor)
    const nearestDelta = Math.abs(new Date(nearest.scheduled_at).getTime() - anchor)
    return rowDelta < nearestDelta ? row : nearest
  }, pool[0])
}

/** CSVs carry no series format. Default a new match to BO3, or BO5 with four or more maps. */
function inferBestOf(mapCount: number) {
  return mapCount >= 4 ? 5 : 3
}

function normalizeTeamKey(value: string | null | undefined) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function flipSide(side: string): 'a' | 'b' {
  return side === 'a' ? 'b' : 'a'
}

function stripForfeitFromMetadata(meta: Record<string, unknown> | null | undefined) {
  if (!meta || typeof meta !== 'object') return {}
  const rest = { ...(meta as Record<string, unknown>) }
  delete rest.forfeit
  return rest
}

/** Preserve match metadata saved while maps and stats were being imported. */
async function saveImportedResult(
  match: Pick<MatchRow, 'id' | 'metadata'>,
  result: {
    team_a_score: number
    team_b_score: number
    winner_team_id: string | null
    stage: string
  },
  metadataPatch: Record<string, unknown>
) {
  let metadata = match.metadata
  const failed = 'Failed to update imported match result'
  for (let attempt = 0; attempt < 3; attempt++) {
    const update = supabaseAdmin
      .from('matches')
      .update({
        ...result,
        status: 'completed',
        ended_at: new Date().toISOString(),
        metadata: { ...stripForfeitFromMetadata(metadata), ...metadataPatch },
      })
      .eq('id', match.id)
    const { data, error: failure } = await (
      metadata === null
        ? update.is('metadata', null)
        : update.eq('metadata', JSON.stringify(metadata))
    ).select('id')
    if (failure) throw error(500, failed)
    if (data?.length) return
    if (attempt === 2) break

    const latest = await supabaseAdmin
      .from('matches')
      .select('metadata')
      .eq('id', match.id)
      .single()
    if (latest.error || !latest.data) throw error(500, failed)
    metadata = latest.data.metadata
  }
  throw error(409, 'The match was edited during import. Try again.')
}

/**
 * An imported result means the series is over, so its streams are too. Best-effort
 * on purpose: the match is already written, and a stale status can be fixed by
 * hand from the match's stream list.
 */
async function endMatchStreams(matchId: string) {
  const { error: streamsError } = await supabaseAdmin
    .from('match_streams')
    .update({ status: 'ended' })
    .eq('match_id', matchId)
    .neq('status', 'ended')

  if (streamsError) console.error('Failed to end match streams after import:', streamsError)
}

type TargetMatchRow = MatchRow & { season_id: string | null; stage: string | null }

/**
 * The existing match an import was explicitly aimed at, or null when the import
 * should find (or create) its match by teams and date as before.
 */
export async function loadTargetMatch(value: unknown): Promise<TargetMatchRow | null> {
  const id = normalizeOptional(value)
  if (!id) return null
  if (!parseOptionalUuid(id)) throw error(400, 'Invalid target match id')

  const { data, error: targetError } = await supabaseAdmin
    .from('matches')
    .select('id, best_of, team_a_id, team_b_id, metadata, status, scheduled_at, season_id, stage')
    .eq('id', id)
    .maybeSingle()

  if (targetError) throw error(500, 'Failed to load the selected match')
  if (!data) throw error(404, 'The selected match no longer exists')
  if (!data.team_a_id || !data.team_b_id) {
    throw error(400, 'The selected match does not have both teams set yet')
  }
  return data as TargetMatchRow
}

type ImportTeam = { id: string; name: string }

async function resolveImportMatch(
  target: TargetMatchRow | null,
  teamA: ImportTeam,
  teamB: ImportTeam,
  scheduledAt: string
): Promise<MatchRow | null> {
  if (target) {
    const samePair =
      (target.team_a_id === teamA.id && target.team_b_id === teamB.id) ||
      (target.team_a_id === teamB.id && target.team_b_id === teamA.id)
    if (!samePair) {
      throw error(
        400,
        `These maps are ${teamA.name} vs ${teamB.name}, which is not the selected match.`
      )
    }
    return target
  }

  const { start, end } = resolutionWindow(scheduledAt)
  const { data, error: failure } = await supabaseAdmin
    .from('matches')
    .select('id, best_of, team_a_id, team_b_id, metadata, status, scheduled_at')
    .or(
      `and(team_a_id.eq.${teamA.id},team_b_id.eq.${teamB.id}),and(team_a_id.eq.${teamB.id},team_b_id.eq.${teamA.id})`
    )
    .gte('scheduled_at', start)
    .lte('scheduled_at', end)
  if (failure) throw error(500, 'Failed to check existing matches')
  return pickNearestMatch(data ?? [], scheduledAt)
}

/** Existing matches own their format, including formats the import cannot create. */
export function resolveImportBestOf(
  match: Pick<MatchRow, 'best_of'> | null,
  value: unknown,
  fallback: number
) {
  const requested = value == null || value === '' ? null : Number(value)
  if (match) {
    if (requested !== null && requested !== match.best_of) {
      throw error(
        409,
        `This match is BO${match.best_of}. Choose its format or change it on the match first.`
      )
    }
    return match.best_of
  }
  if (requested === null) return fallback
  if (![1, 3, 5].includes(requested)) throw error(400, 'Best of must be 1, 3 or 5.')
  return requested
}

export type ImportFormat = { matchId: string | null; bestOf: number }

export function assertImportFormat(actual: ImportFormat, expected?: ImportFormat) {
  if (expected && (expected.matchId !== actual.matchId || expected.bestOf !== actual.bestOf)) {
    throw error(409, 'The match or its series format changed. Preview the import again.')
  }
}

export async function previewImportFormat(
  target: TargetMatchRow | null,
  teamA: ImportTeam,
  teamB: ImportTeam,
  startedAt: string | null,
  requested: unknown,
  mapCount: number
): Promise<ImportFormat> {
  const match = await resolveImportMatch(target, teamA, teamB, parseMatchCsvDate(startedAt ?? ''))
  return {
    matchId: match?.id ?? null,
    bestOf: resolveImportBestOf(match, requested, inferBestOf(mapCount)),
  }
}

export const POST: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>

  const importKind = normalizeOptional(body.importKind) ?? 'series_csv'

  if (importKind === 'forfeit_no_show') {
    return importNoShowForfeit({ payload: body, adminProfileId: admin.id, announce: true })
  }

  return importCompletedSeries({ payload: body, adminProfileId: admin.id, announce: true })
}

export async function importCompletedSeries({
  payload: body,
  adminProfileId,
  announce = false,
  expectedFormat,
}: {
  payload: Record<string, unknown>
  expectedFormat?: ImportFormat
  adminProfileId: string
  /**
   * Post the result to Discord (#match-results, or edit the post already
   * there). Off by default so bulk backfills stay quiet; the admin import
   * routes turn it on.
   */
  announce?: boolean
}) {
  const maps = Array.isArray(body.maps) ? body.maps : []

  const normalizedMaps = (
    maps.length > 0
      ? maps
      : [
          {
            sourceFilename: normalizeOptional(body.sourceFilename) ?? 'match.csv',
            mapName: normalizeOptional(body.mapName),
            scheduledAt: normalizeOptional(body.scheduledAt),
            teamAName: normalizeOptional(body.teamAName),
            teamBName: normalizeOptional(body.teamBName),
            teamARounds: body.teamARounds,
            teamBRounds: body.teamBRounds,
            playerRows: Array.isArray(body.playerRows) ? body.playerRows : [],
          },
        ]
  ) as MapInput[]

  if (normalizedMaps.length === 0) throw error(400, 'No map rows provided')

  const firstMap = normalizedMaps[0]
  const teamAName = normalizeOptional(firstMap.teamAName)
  const teamBName = normalizeOptional(firstMap.teamBName)
  const scheduledAt = parseMatchCsvDate(normalizeOptional(firstMap.scheduledAt) ?? '')
  const displayName =
    normalizeOptional(body.displayName) ??
    normalizeOptional(firstMap.displayName) ??
    normalizeOptional(firstMap.sourceFilename) ??
    'match-import'
  const primarySourceFilename = normalizeOptional(firstMap.sourceFilename) ?? 'match.csv'

  // An admin can point the import at a match that already exists (scheduled by
  // hand, or live right now) instead of leaving it to the team + date search —
  // which misses a match whose scheduled time drifted, and then creates a
  // duplicate. The target also supplies the stage and season when not given.
  const targetMatch = await loadTargetMatch(body.targetMatchId)
  const stage = parseImportStage(normalizeOptional(body.stage) ?? targetMatch?.stage)

  if (!teamAName || !teamBName) throw error(400, 'Both team names are required')
  if (teamAName === teamBName) throw error(400, 'Teams must be different')

  const canonicalTeams = [normalizeTeamKey(teamAName), normalizeTeamKey(teamBName)].sort()

  for (const [index, map] of normalizedMaps.entries()) {
    const mapTeams = [
      normalizeTeamKey(normalizeOptional(map.teamAName)),
      normalizeTeamKey(normalizeOptional(map.teamBName)),
    ].sort()
    if (mapTeams[0] !== canonicalTeams[0] || mapTeams[1] !== canonicalTeams[1]) {
      throw error(400, `Map ${index + 1} teams do not match the rest of the series`)
    }
    // A forfeited map has no scoreboard by design, so it is the one map allowed
    // to arrive with no players.
    if (map.isForfeit !== true && (!Array.isArray(map.playerRows) || map.playerRows.length === 0)) {
      throw error(400, `Map ${index + 1} has no player rows`)
    }
  }

  // Defaults to the active season; an explicit id backfills a past one without
  // having to make it active first.
  const seasonId =
    targetMatch && targetMatch.season_id
      ? targetMatch.season_id
      : await resolveTargetSeasonId(body.seasonId)

  const [teams, profiles, riotAccounts] = await Promise.all([
    getApprovedTeamsForImports(seasonId),
    getProfilesForImports(),
    getRiotAccountsForImports(),
  ])
  const teamMatcher = buildTeamMatcher(teams)
  const profileMatcher = buildProfileMatcher(profiles, riotAccounts)

  const importedTeamA = teamMatcher.byMatchName(teamAName)
  const importedTeamB = teamMatcher.byMatchName(teamBName)
  if (!importedTeamA || !importedTeamB) {
    throw error(
      400,
      `Unmatched teams: ${[!importedTeamA ? teamAName : null, !importedTeamB ? teamBName : null].filter(Boolean).join(', ')}`
    )
  }
  if (importedTeamA.id === importedTeamB.id)
    throw error(400, 'Teams must resolve to different teams')

  let match = await resolveImportMatch(targetMatch, importedTeamA, importedTeamB, scheduledAt)
  const bestOf = resolveImportBestOf(match, body.bestOf, inferBestOf(normalizedMaps.length))
  assertImportFormat({ matchId: match?.id ?? null, bestOf }, expectedFormat)
  if (!match) {
    const { data: createdMatch, error: createMatchError } = await supabaseAdmin
      .from('matches')
      .insert({
        status: 'completed',
        approval_status: 'approved',
        best_of: bestOf,
        scheduled_at: scheduledAt,
        ended_at: scheduledAt,
        team_a_id: importedTeamA.id,
        team_b_id: importedTeamB.id,
        team_a_score: 0,
        team_b_score: 0,
        winner_team_id: null,
        submitted_by_profile_id: adminProfileId,
        approved_by_profile_id: adminProfileId,
        approved_at: new Date().toISOString(),
        season_id: seasonId,
        stage,
        metadata: {
          imported_from_csv: true,
          has_series_result: true,
          match_import_name_a: teamAName,
          match_import_name_b: teamBName,
        },
      })
      .select('id, best_of, team_a_id, team_b_id, metadata, status, scheduled_at')
      .single()

    if (createMatchError || !createdMatch) throw error(500, 'Failed to create match')
    match = createdMatch
  }

  const importMatchesTeamA = match.team_a_id === importedTeamA.id

  const preliminarySeriesMaps = normalizedMaps.map((map, mapIndex) => {
    const mapTeamAName = normalizeOptional(map.teamAName)
    const mapTeamBName = normalizeOptional(map.teamBName)
    const isCanonicalOrder =
      normalizeTeamKey(mapTeamAName) === normalizeTeamKey(teamAName) &&
      normalizeTeamKey(mapTeamBName) === normalizeTeamKey(teamBName)
    const isFlippedOrder =
      normalizeTeamKey(mapTeamAName) === normalizeTeamKey(teamBName) &&
      normalizeTeamKey(mapTeamBName) === normalizeTeamKey(teamAName)

    if (!isCanonicalOrder && !isFlippedOrder) {
      throw error(400, `Map ${mapIndex + 1} teams do not match the series matchup`)
    }

    const rawTeamARounds = parseInteger(map.teamARounds, `Map ${mapIndex + 1} Team A rounds`)
    const rawTeamBRounds = parseInteger(map.teamBRounds, `Map ${mapIndex + 1} Team B rounds`)
    const playerRowsInput = Array.isArray(map.playerRows)
      ? (map.playerRows as PlayerRowInput[])
      : []
    const rawRows = playerRowsInput.map((row, index) => ({
      player_name: normalizeOptional(row.player_name) ?? `Player ${index + 1}`,
      agents: normalizeOptional(row.agents),
      side: row.side === 'b' ? 'b' : 'a',
      profile_id:
        normalizeOptional(row.profile_id) ??
        // PUUID (from the Riot import's row metadata) resolves first, so a
        // renamed-but-known player still matches; name is the CSV fallback.
        profileMatcher.resolve(
          normalizeOptional(row.player_name) ?? '',
          puuidFromMetadata(row.metadata)
        ),
      acs: Number(row.acs ?? 0),
      kills: parseInteger(row.kills ?? 0, 'Kills'),
      deaths: parseInteger(row.deaths ?? 0, 'Deaths'),
      assists: parseInteger(row.assists ?? 0, 'Assists'),
      kd: Number(row.kd ?? 0),
      adr: Number(row.adr ?? 0),
      kast_pct: Number(row.kast_pct ?? 0),
      fk: parseInteger(row.fk ?? 0, 'FK'),
      fd: parseInteger(row.fd ?? 0, 'FD'),
      hs_pct: Number(row.hs_pct ?? 0),
      plants: parseInteger(row.plants ?? 0, 'Plants'),
      defuses: parseInteger(row.defuses ?? 0, 'Defuses'),
      econ_rating: Number(row.econ_rating ?? 0),
      mk_2k: optionalInteger(row.mk_2k),
      mk_3k: optionalInteger(row.mk_3k),
      mk_4k: optionalInteger(row.mk_4k),
      mk_5k: optionalInteger(row.mk_5k),
      mk_6k: optionalInteger(row.mk_6k),
      mk_7k: optionalInteger(row.mk_7k),
      clutches_won: optionalInteger(row.clutches_won),
      clutches_attempted: optionalInteger(row.clutches_attempted),
      metadata:
        row.metadata && typeof row.metadata === 'object'
          ? (row.metadata as Record<string, unknown>)
          : null,
    }))

    return {
      sourceFilename: normalizeOptional(map.sourceFilename) ?? `map-${mapIndex + 1}.csv`,
      mapName: normalizeOptional(map.mapName),
      rawTeamARounds,
      rawTeamBRounds,
      isFlippedOrder,
      isForfeit: map.isForfeit === true,
      forfeitLabel: normalizeOptional(map.forfeitLabel),
      footerTeamAId: isFlippedOrder ? importedTeamB.id : importedTeamA.id,
      footerTeamBId: isFlippedOrder ? importedTeamA.id : importedTeamB.id,
      rawRows,
    }
  })

  const resolvedProfileIds = Array.from(
    new Set(
      preliminarySeriesMaps.flatMap((map) =>
        map.rawRows.map((row) => row.profile_id).filter(Boolean)
      )
    )
  ) as string[]

  // Judged against the rosters as of the match day, so importing a match from
  // before a mid-event move credits the player to the team they were on then.
  const importedTeamByProfileId = new Map<string, string>()
  if (resolvedProfileIds.length > 0) {
    const rosters = (
      await loadRosterTimeline(null, [importedTeamA.id, importedTeamB.id]).catch(() => {
        throw error(500, 'Failed to resolve imported player teams')
      })
    ).at(matchRosterTime(match))
    for (const [teamId, roster] of rosters) {
      for (const profileId of roster.profileIds) importedTeamByProfileId.set(profileId, teamId)
    }
  }

  const normalizedSeriesMaps = preliminarySeriesMaps.map((map) => {
    const directMatches = map.rawRows.reduce((total: number, row) => {
      const teamId = row.profile_id ? (importedTeamByProfileId.get(row.profile_id) ?? null) : null
      if (!teamId) return total
      return (
        total +
        Number(
          (row.side === 'a' && teamId === map.footerTeamAId) ||
            (row.side === 'b' && teamId === map.footerTeamBId)
        )
      )
    }, 0)

    const swappedMatches = map.rawRows.reduce((total: number, row) => {
      const teamId = row.profile_id ? (importedTeamByProfileId.get(row.profile_id) ?? null) : null
      if (!teamId) return total
      return (
        total +
        Number(
          (row.side === 'a' && teamId === map.footerTeamBId) ||
            (row.side === 'b' && teamId === map.footerTeamAId)
        )
      )
    }, 0)

    const footerAlignedRows =
      swappedMatches > directMatches
        ? map.rawRows.map((row) => ({ ...row, side: flipSide(row.side) }))
        : map.rawRows

    const canonicalTeamARounds = map.isFlippedOrder ? map.rawTeamBRounds : map.rawTeamARounds
    const canonicalTeamBRounds = map.isFlippedOrder ? map.rawTeamARounds : map.rawTeamBRounds
    const totalRounds = canonicalTeamARounds + canonicalTeamBRounds

    const normalizedRows = footerAlignedRows.map((row) => {
      const side = map.isFlippedOrder ? flipSide(row.side) : row.side
      const roundsWon = side === 'a' ? canonicalTeamARounds : canonicalTeamBRounds
      const roundsLost = side === 'a' ? canonicalTeamBRounds : canonicalTeamARounds

      return {
        ...row,
        side,
        games: 1,
        games_won: roundsWon > roundsLost ? 1 : 0,
        games_lost: roundsWon < roundsLost ? 1 : 0,
        rounds: totalRounds,
        rounds_won: roundsWon,
        rounds_lost: roundsLost,
        kpg: row.kills,
        kpr: totalRounds > 0 ? row.kills / totalRounds : 0,
        dpg: row.deaths,
        dpr: totalRounds > 0 ? row.deaths / totalRounds : 0,
        apg: row.assists,
        apr: totalRounds > 0 ? row.assists / totalRounds : 0,
        fkpg: row.fk,
        fdpg: row.fd,
        plants_per_game: row.plants,
        defuses_per_game: row.defuses,
      }
    })

    return {
      sourceFilename: map.sourceFilename,
      mapName: map.mapName,
      isForfeit: map.isForfeit,
      forfeitLabel: map.forfeitLabel,
      rawTeamARounds: map.rawTeamARounds,
      rawTeamBRounds: map.rawTeamBRounds,
      mapTeamARounds: importMatchesTeamA ? canonicalTeamARounds : canonicalTeamBRounds,
      mapTeamBRounds: importMatchesTeamA ? canonicalTeamBRounds : canonicalTeamARounds,
      normalizedRows,
    }
  })

  const unresolvedPlayers = Array.from(
    new Set(
      normalizedSeriesMaps.flatMap((map) =>
        map.normalizedRows.filter((row) => !row.profile_id).map((row) => row.player_name)
      )
    )
  )

  const seriesTeamAScore = normalizedSeriesMaps.reduce(
    (total, map) => total + (map.mapTeamARounds > map.mapTeamBRounds ? 1 : 0),
    0
  )
  const seriesTeamBScore = normalizedSeriesMaps.reduce(
    (total, map) => total + (map.mapTeamBRounds > map.mapTeamARounds ? 1 : 0),
    0
  )

  const mapWinnerTeamId = winnerFromMapSeriesScore(
    seriesTeamAScore,
    seriesTeamBScore,
    match.team_a_id,
    match.team_b_id
  )

  const officialWinnerTeamId = parseOptionalUuid(body.officialWinnerTeamId)
  const forfeitingTeamIdOpt = parseOptionalUuid(body.forfeitingTeamId)
  const forfeitingReason = normalizeOptional(body.forfeitReason)
  const mapNotes = parseMapNotes(body.mapNotes)

  let winnerTeamId: string | null
  let adminMatchForfeit: AdminAwardResolution['matchForfeit']
  let perMapForfeitMeta: AdminAwardResolution['perMapForfeitMeta']

  try {
    const resolved = resolveAdminAwardForfeit({
      mapWinnerTeamId,
      officialWinnerTeamId,
      forfeitingTeamId: forfeitingTeamIdOpt,
      teamAId: match.team_a_id,
      teamBId: match.team_b_id,
      reason: forfeitingReason,
      mapNotes,
      mapCount: normalizedSeriesMaps.length,
    })
    winnerTeamId = resolved.winnerTeamId
    adminMatchForfeit = resolved.matchForfeit
    perMapForfeitMeta = resolved.perMapForfeitMeta
  } catch (e) {
    throw error(400, e instanceof Error ? e.message : 'Invalid forfeit override')
  }

  const batchId = crypto.randomUUID()
  const importedAt = new Date().toISOString()
  const { error: batchError } = await supabaseAdmin.from('stat_import_batches').insert({
    id: batchId,
    uploaded_by_profile_id: adminProfileId,
    source_filename: primarySourceFilename,
    display_name: displayName,
    import_kind: 'aggregate',
    status: 'applied',
    dry_run: false,
    row_count: normalizedSeriesMaps.reduce((total, map) => total + map.normalizedRows.length, 0),
    accepted_count: normalizedSeriesMaps.reduce(
      (total, map) => total + map.normalizedRows.length,
      0
    ),
    rejected_count: unresolvedPlayers.length,
    approved_by_profile_id: adminProfileId,
    approved_at: importedAt,
    metadata: {
      import_type: 'match_csv',
      match_id: match.id,
      map_count: normalizedSeriesMaps.length,
      unresolved_players: unresolvedPlayers,
    },
  })

  if (batchError) throw error(500, 'Failed to create import batch')

  const { data: existingMaps, error: existingMapsError } = await supabaseAdmin
    .from('match_maps')
    .select('id, map_order, source_filename, map_name')
    .eq('match_id', match.id)
    .order('map_order', { ascending: true })

  if (existingMapsError) throw error(500, 'Failed to load existing maps')

  if ((existingMaps ?? []).length > 0) {
    const existingMapIds = (existingMaps ?? []).map((entry) => entry.id)

    const { error: deleteMapStatsError } = await supabaseAdmin
      .from('player_match_map_stats')
      .delete()
      .in('match_map_id', existingMapIds)

    if (deleteMapStatsError) throw error(500, 'Failed to clear existing map stats for re-import')

    const { error: deleteMapsError } = await supabaseAdmin
      .from('match_maps')
      .delete()
      .eq('match_id', match.id)

    if (deleteMapsError) throw error(500, 'Failed to clear existing maps for re-import')
  }

  const insertedMapIds: string[] = []

  for (const [mapIndex, map] of normalizedSeriesMaps.entries()) {
    const mapOrder = mapIndex + 1
    // A map imported as a forfeit records who conceded it (the team behind on the
    // forfeit scoreline) regardless of any series-level override; otherwise the
    // per-map slice from an admin-award override applies.
    const forfeitSlice = map.isForfeit
      ? {
          forfeiting_team_id:
            map.mapTeamARounds > map.mapTeamBRounds ? match.team_b_id : match.team_a_id,
          ...(map.forfeitLabel ? { label: map.forfeitLabel } : {}),
        }
      : perMapForfeitMeta.get(mapOrder)
    const { data: createdMap, error: createMapError } = await supabaseAdmin
      .from('match_maps')
      .insert({
        match_id: match.id,
        map_order: mapOrder,
        map_name: map.mapName,
        team_a_rounds: map.mapTeamARounds,
        team_b_rounds: map.mapTeamBRounds,
        imported_by_profile_id: adminProfileId,
        source_filename: map.sourceFilename,
        metadata: {
          import_batch_id: batchId,
          imported_at: importedAt,
          ...(forfeitSlice ? { forfeit: forfeitSlice } : {}),
        },
      })
      .select('id')
      .single()

    if (createMapError || !createdMap) throw error(500, `Failed to create map ${mapIndex + 1}`)
    const matchMapId = createdMap.id

    insertedMapIds.push(matchMapId)

    const rowsToInsert = map.normalizedRows.map((row) => {
      const isImportTeamA = row.side === 'a'
      const teamId = isImportTeamA === importMatchesTeamA ? match.team_a_id : match.team_b_id

      return {
        match_map_id: matchMapId,
        match_id: match.id,
        profile_id: row.profile_id,
        team_id: teamId,
        player_name: row.player_name,
        // First-class copy of the Riot PUUID (also kept in metadata for the
        // richer breakdown). Indexed, so relinking a player's whole history by
        // identity is a single indexed update rather than a jsonb scan.
        puuid: puuidFromMetadata(row.metadata),
        agents: row.agents,
        games: row.games,
        games_won: row.games_won,
        games_lost: row.games_lost,
        rounds: row.rounds,
        rounds_won: row.rounds_won,
        rounds_lost: row.rounds_lost,
        acs: row.acs,
        kd: row.kd,
        kast_pct: row.kast_pct,
        adr: row.adr,
        kills: row.kills,
        deaths: row.deaths,
        assists: row.assists,
        fk: row.fk,
        fd: row.fd,
        hs_pct: row.hs_pct,
        econ_rating: row.econ_rating,
        kpg: row.kpg,
        kpr: row.kpr,
        dpg: row.dpg,
        dpr: row.dpr,
        apg: row.apg,
        apr: row.apr,
        fkpg: row.fkpg,
        fdpg: row.fdpg,
        plants: row.plants,
        plants_per_game: row.plants_per_game,
        defuses: row.defuses,
        defuses_per_game: row.defuses_per_game,
        mk_2k: row.mk_2k,
        mk_3k: row.mk_3k,
        mk_4k: row.mk_4k,
        mk_5k: row.mk_5k,
        mk_6k: row.mk_6k,
        mk_7k: row.mk_7k,
        clutches_won: row.clutches_won,
        clutches_attempted: row.clutches_attempted,
        metadata: {
          // Extra detail from richer sources — the Riot match import sends a
          // puuid and the per-size clutch breakdown. Spread first so the
          // importer's own provenance below always wins.
          ...(row.metadata ?? {}),
          import_batch_id: batchId,
          import_side: row.side,
          source_filename: map.sourceFilename,
        },
      }
    })

    // A forfeited map has no scoreboard, so there is nothing to insert.
    if (rowsToInsert.length > 0) {
      const { error: insertStatsError } = await supabaseAdmin
        .from('player_match_map_stats')
        .insert(rowsToInsert)
      if (insertStatsError)
        throw error(500, `Failed to insert player map stats for map ${mapIndex + 1}`)
    }
  }

  // Manual per-match overrides win over automatic matching, and are stored by
  // match so they re-apply on every re-import. Applied before the rebuild so
  // the series aggregates credit the reassigned profile.
  await applyMatchStatReassignments(match.id)

  await rebuildPlayerMatchStats(match.id)

  await saveImportedResult(
    match,
    {
      team_a_score: seriesTeamAScore,
      team_b_score: seriesTeamBScore,
      winner_team_id: winnerTeamId,
      stage,
    },
    {
      imported_from_csv: true,
      has_series_result: true,
      latest_map_import_batch_id: batchId,
      imported_map_count: insertedMapIds.length,
      ...(adminMatchForfeit ? { forfeit: adminMatchForfeit } : {}),
    }
  )

  await endMatchStreams(match.id)

  // Live stat batches covering this match refill themselves here — that is how
  // a "Season 5 Kickoff" batch set up in advance stays current. Best-effort on
  // purpose: the match is already written, and a batch that failed to rebuild
  // can be fixed with the Regenerate button.
  // Standings, seeds and season accolades follow the same way.
  const refreshedBatches = await refreshDerivedDataForMatch({
    matchId: match.id,
    adminProfileId,
  }).catch((err) => {
    console.error('Failed to refresh derived data after match import:', err)
    return []
  })

  if (announce) inBackground('match result', () => postMatchResult(match.id))

  return json({
    success: true,
    matchId: match.id,
    bestOf,
    mapIds: insertedMapIds,
    teamAScore: seriesTeamAScore,
    teamBScore: seriesTeamBScore,
    unresolvedPlayers,
    refreshedBatches,
  })
}

export async function importNoShowForfeit({
  payload: body,
  adminProfileId,
  announce = false,
}: {
  payload: Record<string, unknown>
  adminProfileId: string
  /**
   * Post the result to Discord (#match-results, or edit the post already
   * there). Off by default so bulk backfills stay quiet; the admin import
   * routes turn it on.
   */
  announce?: boolean
}) {
  const teamAName = normalizeOptional(body.teamAName)
  const teamBName = normalizeOptional(body.teamBName)
  const scheduledAtRaw = normalizeOptional(body.scheduledAt)
  const displayName = normalizeOptional(body.displayName) ?? 'forfeit-no-show'

  if (!teamAName || !teamBName) throw error(400, 'Both team names are required')
  if (!scheduledAtRaw) throw error(400, 'scheduledAt is required')
  if (teamAName === teamBName) throw error(400, 'Teams must be different')

  const scheduledAt = parseMatchCsvDate(scheduledAtRaw)
  const winnerTeamId = parseOptionalUuid(body.winnerTeamId)
  if (!winnerTeamId) throw error(400, 'winnerTeamId must be a valid UUID')

  const teamAScore = Number(body.teamAScore ?? 2)
  const teamBScore = Number(body.teamBScore ?? 0)
  if (!Number.isInteger(teamAScore) || teamAScore < 0)
    throw error(400, 'teamAScore must be a non-negative integer')
  if (!Number.isInteger(teamBScore) || teamBScore < 0)
    throw error(400, 'teamBScore must be a non-negative integer')

  const stage = parseImportStage(body.stage)

  const seasonId = await resolveTargetSeasonId(body.seasonId)

  const teams = await getApprovedTeamsForImports(seasonId)
  const teamMatcher = buildTeamMatcher(teams)

  const importedTeamA = teamMatcher.byMatchName(teamAName)
  const importedTeamB = teamMatcher.byMatchName(teamBName)
  if (!importedTeamA || !importedTeamB) {
    throw error(
      400,
      `Unmatched teams: ${[!importedTeamA ? teamAName : null, !importedTeamB ? teamBName : null].filter(Boolean).join(', ')}`
    )
  }
  if (importedTeamA.id === importedTeamB.id)
    throw error(400, 'Teams must resolve to different teams')

  if (![importedTeamA.id, importedTeamB.id].includes(winnerTeamId)) {
    throw error(400, 'winnerTeamId must be one of the two resolved teams')
  }

  const winnerAhead =
    winnerTeamId === importedTeamA.id ? teamAScore > teamBScore : teamBScore > teamAScore
  if (!winnerAhead) {
    throw error(400, 'Scores must favor the winning team')
  }

  const targetMatch = await loadTargetMatch(body.targetMatchId)
  let match = await resolveImportMatch(targetMatch, importedTeamA, importedTeamB, scheduledAt)
  const bestOf = resolveImportBestOf(match, body.bestOf, 3)
  if (!match) {
    const { data: createdMatch, error: createMatchError } = await supabaseAdmin
      .from('matches')
      .insert({
        status: 'completed',
        approval_status: 'approved',
        best_of: bestOf,
        scheduled_at: scheduledAt,
        ended_at: scheduledAt,
        team_a_id: importedTeamA.id,
        team_b_id: importedTeamB.id,
        team_a_score: 0,
        team_b_score: 0,
        winner_team_id: null,
        submitted_by_profile_id: adminProfileId,
        approved_by_profile_id: adminProfileId,
        approved_at: new Date().toISOString(),
        season_id: seasonId,
        stage,
        metadata: {
          imported_from_csv: true,
          has_series_result: true,
          match_import_name_a: teamAName,
          match_import_name_b: teamBName,
        },
      })
      .select('id, best_of, team_a_id, team_b_id, metadata, status, scheduled_at')
      .single()

    if (createMatchError || !createdMatch) throw error(500, 'Failed to create match')
    match = createdMatch
  }

  const canonicalAScore = match.team_a_id === importedTeamA.id ? teamAScore : teamBScore
  const canonicalBScore = match.team_b_id === importedTeamB.id ? teamBScore : teamAScore

  const result = await writeNoShowForfeit(match, {
    winnerTeamId,
    teamAScore: canonicalAScore,
    teamBScore: canonicalBScore,
    bestOf,
    stage,
    displayName,
    adminProfileId,
    announce,
  })
  return json(result)
}

/**
 * Record an existing match as a no-show forfeit: clear any maps and stats it
 * held, set the series score and winner, and tag who forfeited. Scores are the
 * match's own team A / team B. Shared by the admin importer and an approved
 * captain series-forfeit submission.
 */
export async function writeNoShowForfeit(
  match: Pick<MatchRow, 'id' | 'team_a_id' | 'team_b_id' | 'metadata'>,
  opts: {
    winnerTeamId: string
    teamAScore: number
    teamBScore: number
    bestOf: number
    stage: string
    displayName: string
    adminProfileId: string
    reason?: string | null
    announce?: boolean
  }
) {
  const { winnerTeamId, stage, displayName, adminProfileId, announce = false } = opts
  const canonicalAScore = opts.teamAScore
  const canonicalBScore = opts.teamBScore
  if (winnerTeamId !== match.team_a_id && winnerTeamId !== match.team_b_id) {
    throw error(400, 'The forfeit winner must be one of the match teams')
  }

  const { data: existingMaps, error: existingMapsError } = await supabaseAdmin
    .from('match_maps')
    .select('id')
    .eq('match_id', match.id)

  if (existingMapsError) throw error(500, 'Failed to load existing maps')

  if ((existingMaps ?? []).length > 0) {
    const existingMapIds = (existingMaps ?? []).map((entry) => entry.id)
    await supabaseAdmin.from('player_match_map_stats').delete().in('match_map_id', existingMapIds)
    await supabaseAdmin.from('match_maps').delete().eq('match_id', match.id)
  }

  await rebuildPlayerMatchStats(match.id)

  const forfeitingTeamId = winnerTeamId === match.team_a_id ? match.team_b_id : match.team_a_id
  await saveImportedResult(
    match,
    {
      team_a_score: canonicalAScore,
      team_b_score: canonicalBScore,
      winner_team_id: winnerTeamId,
      stage,
    },
    {
      imported_from_csv: true,
      has_series_result: true,
      import_display_name: displayName,
      forfeit: {
        kind: 'no_show',
        forfeiting_team_id: forfeitingTeamId,
        ...(opts.reason ? { reason: opts.reason } : {}),
      },
    }
  )

  await endMatchStreams(match.id)

  // Any maps it held before were just deleted, so the stat batches and records
  // that counted them rebuild too, not only the standings.
  const refreshedBatches = await refreshDerivedDataForMatch({
    matchId: match.id,
    adminProfileId,
  }).catch((err) => {
    console.error('Failed to refresh derived data after forfeit import:', err)
    return []
  })

  if (announce) inBackground('match result', () => postMatchResult(match.id))

  return {
    success: true as const,
    matchId: match.id,
    mapIds: [] as string[],
    teamAScore: canonicalAScore,
    teamBScore: canonicalBScore,
    unresolvedPlayers: [] as string[],
    refreshedBatches,
  }
}
