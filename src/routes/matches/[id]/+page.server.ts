import { error, isHttpError } from '@sveltejs/kit'
import { joinDescription, leagueTime, type PageMeta } from '#lib/meta.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { cachePublicPage } from '#lib/server/cache.ts'
import { average, sum, weightedAverage } from '#lib/server/math.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { isQueuedMatch, loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { resolveMatchStageKey } from '#lib/stats/sections.ts'
import { loadCommentThread, loadViewerThread } from '#lib/server/comments/index.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { getSeasonStandingsRanks } from '#lib/server/leaderboard/ranks.ts'
import { getMatchReportState } from '#lib/server/matches/reports.ts'
import { loadMatchOdds } from '#lib/server/predictions.ts'
import { loadMatchPreview } from '#lib/server/matches/preview.ts'
import { loadVeto, loadVetoMatch, loadVetoRosters, vetoActorFor } from '#lib/server/matches/veto.ts'
import { importedVetoLines } from '#lib/matches/veto.ts'
import {
  getValorantMapLookup,
  mapThumbFor,
  parseVetoLine,
  resolveVetoActions,
} from '#lib/server/valorant/maps.ts'
import {
  loadRosterSets,
  loadMatchSubOverrides,
  matchRosterTime,
  resolveIsSub,
} from '#lib/server/matches/subs.ts'

function normalizePlayerKey(
  teamId: string | null | undefined,
  profileId: string | null | undefined,
  playerName: string | null | undefined
) {
  return `${teamId ?? 'team'}:${
    profileId ??
    String(playerName ?? '')
      .trim()
      .toLowerCase()
  }`
}

type LoadInput = { params: { id: string }; locals: App.Locals; depends?: (dep: string) => void }

export const load = async ({ params, locals, depends }: LoadInput) => {
  depends?.('app:viewer')
  if (!params.id) throw error(400, 'Missing match id')
  const { user } = locals
  const isAdmin = user?.role === 'admin'
  const comments = user && loadViewerThread('match', params.id, user)

  // The shared copy is loaded without knowing who asked. What belongs to the viewer, such as a
  // captain's stand-in roster, is read beside it and never cached.
  const [page, viewer, odds] = await Promise.all([
    cachePublicPage(
      locals,
      `match:${params.id}`,
      () => loadMatch(params.id, isAdmin),
      // Until a match is over its veto and score can change at any moment.
      (page) => page.match.status === 'completed'
    ),
    loadMatchViewer(params.id, user),
    loadMatchOdds(),
  ])

  return { ...page, ...viewer, odds: odds[params.id] ?? null, comments: comments ?? page.comments }
}

/** What only this viewer may see: their team, its stand-in rosters, and their report. */
async function loadMatchViewer(matchId: string, user: App.Locals['user']) {
  const isAdmin = user?.role === 'admin'
  const profileId = await getViewerProfileId(user)
  const vetoMatch = profileId
    ? await loadVetoMatch(matchId).catch((err) => {
        // `loadMatch` answers a missing match, and shows the page without a veto.
        if (!isHttpError(err, 404) && !isHttpError(err, 503))
          console.error('Failed to load the veto viewer:', err)
        return null
      })
    : null

  const veto = async () => {
    const actor = profileId && vetoMatch ? await vetoActorFor(profileId, vetoMatch) : null
    const rosters =
      vetoMatch && (isAdmin || actor?.captainTeamId) ? await loadVetoRosters(vetoMatch) : {}
    return {
      vetoTeamId: actor?.teamId ?? null,
      vetoCaptainTeamId: actor?.captainTeamId ?? null,
      vetoRosters: rosters,
    }
  }
  const [vetoViewer, report] = await Promise.all([
    veto().catch((err) => {
      console.error('Failed to load veto viewer:', err)
      return { vetoTeamId: null, vetoCaptainTeamId: null, vetoRosters: {} }
    }),
    vetoMatch
      ? getMatchReportState(profileId, vetoMatch).catch((err) => {
          console.error('Failed to load match report state:', err)
          return null
        })
      : null,
  ])
  return { viewer: { isAdmin, profileId }, report, ...vetoViewer }
}

/** The public page. Admins get a few extra fields, and never share theirs. */
async function loadMatch(matchId: string, isAdmin: boolean) {
  const { data: match, error: matchError } = await supabaseAdmin
    .from('matches')
    .select(
      `
      id,
      season_id,
      status,
      approval_status,
      best_of,
      scheduled_at,
      started_at,
      ended_at,
      team_a_id,
      team_b_id,
      team_a_score,
      team_b_score,
      winner_team_id,
      stage,
      metadata,
      team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
      team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path)
    `
    )
    .eq('id', matchId)
    .maybeSingle()

  if (matchError) throw error(500, 'Failed to load match')
  if (match?.approval_status !== 'approved') throw error(404, 'Match not found')
  if (!isAdmin && isQueuedMatch(match, await loadQueuedTeams())) throw error(404, 'Match not found')

  const vetoRequest = loadVetoMatch(matchId)
    .then((vetoMatch) => ({ ...loadVeto(vetoMatch), hasRun: vetoMatch.veto_run !== null }))
    .catch((err) => {
      if (!isHttpError(err, 503)) console.error('Failed to load the veto:', err)
      return null
    })
  const upcoming = match.status !== 'completed' && match.status !== 'cancelled'
  // None of this needs the scorecard, so it loads alongside it.
  // Signed-in viewers load their own thread.
  const commentsRequest = isAdmin ? [] : loadCommentThread('match', matchId)
  const seedsRequest = getSeasonStandingsRanks(match.season_id)
  const previewRequest = upcoming
    ? loadMatchPreview(match).catch((err) => {
        console.error('Failed to load the match preview:', err)
        return null
      })
    : null
  // If the scorecard fails first, a later failure here has nobody waiting for it.
  Promise.all([commentsRequest, seedsRequest]).catch(() => {})

  const [
    { data: streams },
    { data: maps, error: mapsError },
    { data: mapStats, error: mapStatsError },
    rosterSets,
    subOverrides,
  ] = await Promise.all([
    supabaseAdmin
      .from('match_streams')
      .select('id, match_id, platform, stream_url, is_primary, status, created_at, metadata')
      .eq('match_id', matchId)
      .order('is_primary', { ascending: false }),
    supabaseAdmin
      .from('match_maps')
      .select('id, map_order, map_name, team_a_rounds, team_b_rounds, is_voided, metadata')
      .eq('match_id', matchId)
      .order('map_order', { ascending: true }),
    supabaseAdmin
      .from('player_match_map_stats')
      .select(
        'match_map_id, profile_id, team_id, player_name, agents, acs, kills, deaths, assists, kd, adr, kast_pct, hs_pct, econ_rating, rounds, fk, fd, plants, defuses, mk_2k, mk_3k, mk_4k, mk_5k, mk_6k, mk_7k, clutches_won, clutches_attempted, puuid:metadata->>puuid, duels:metadata->duels, clutch_breakdown:metadata->clutch_breakdown, profile:profiles!player_match_map_stats_profile_id_fkey(display_name)'
      )
      .eq('match_id', matchId),
    loadRosterSets(
      (match as { season_id?: string | null }).season_id,
      [match.team_a_id, match.team_b_id],
      matchRosterTime(match)
    ),
    loadMatchSubOverrides(matchId),
  ])

  if (mapsError) throw error(500, 'Failed to load match maps')
  if (mapStatsError) throw error(500, 'Failed to load match map stats')

  const normalizedMaps = (maps ?? []).map((map) => {
    const rows = (mapStats ?? [])
      .filter((row) => row.match_map_id === map.id)
      .map((row) => {
        const profile = (Array.isArray(row.profile) ? row.profile[0] : row.profile) as {
          display_name: string | null
        } | null
        const fallbackRounds = Number(map.team_a_rounds ?? 0) + Number(map.team_b_rounds ?? 0)
        const rowRounds = Number(row.rounds ?? 0)
        const puuid = row.puuid as string | null
        return {
          profile_id: row.profile_id,
          team_id: row.team_id,
          is_sub: resolveIsSub({
            overrides: subOverrides,
            roster: row.team_id ? rosterSets.get(row.team_id) : undefined,
            profileId: row.profile_id,
            playerName: row.player_name,
            puuid,
          }),
          player_name: row.player_name ?? profile?.display_name ?? 'Player',
          profile_name: profile?.display_name ?? null,
          agents: row.agents ?? null,
          acs: row.acs,
          kills: row.kills,
          deaths: row.deaths,
          assists: row.assists,
          kd: row.kd,
          adr: row.adr,
          kast_pct: row.kast_pct,
          hs_pct: row.hs_pct,
          econ_rating: row.econ_rating,
          rounds: rowRounds > 0 ? rowRounds : fallbackRounds,
          fk: row.fk,
          fd: row.fd,
          plants: row.plants,
          defuses: row.defuses,
          // Null on CSV-imported maps, which never had these counted. The UI
          // shows a dash for those rather than a misleading zero.
          mk_2k: row.mk_2k ?? null,
          mk_3k: row.mk_3k ?? null,
          mk_4k: row.mk_4k ?? null,
          mk_5k: row.mk_5k ?? null,
          mk_6k: row.mk_6k ?? null,
          mk_7k: row.mk_7k ?? null,
          clutches_won: row.clutches_won ?? null,
          clutches_attempted: row.clutches_attempted ?? null,
          // Riot puuid keys the head-to-head grid; the breakdown sizes clutches.
          puuid,
          duels: (row.duels ?? null) as Record<string, number> | null,
          clutch_breakdown: (row.clutch_breakdown ?? null) as ClutchBreakdown | null,
        }
      })

    const meta = map.metadata as Record<string, unknown> | null | undefined
    const mapForfeit = meta?.forfeit as { forfeiting_team_id?: string; label?: string } | undefined

    return {
      id: map.id,
      map_order: map.map_order,
      map_label: `Map ${map.map_order}`,
      map_name: map.map_name ?? null,
      team_a_rounds: map.team_a_rounds ?? 0,
      team_b_rounds: map.team_b_rounds ?? 0,
      is_voided: map.is_voided ?? false,
      stats: rows,
      forfeit: mapForfeit ?? null,
    }
  })

  const teamARow = Array.isArray(match.team_a) ? match.team_a[0] : match.team_a
  const teamBRow = Array.isArray(match.team_b) ? match.team_b[0] : match.team_b

  function nameForTeamId(teamId: string | null | undefined): string | null {
    if (!teamId) return null
    if (teamARow && (teamARow as { id?: string }).id === teamId)
      return (teamARow as { name?: string }).name ?? null
    if (teamBRow && (teamBRow as { id?: string }).id === teamId)
      return (teamBRow as { name?: string }).name ?? null
    return null
  }

  const matchMeta = match.metadata as Record<string, unknown> | null
  const rawForfeit = matchMeta?.forfeit as
    | {
        kind?: string
        forfeiting_team_id?: string
        reason?: string
        map_notes?: Record<string, string>
      }
    | undefined

  const forfeitDisplay =
    rawForfeit?.kind === 'admin_award' || rawForfeit?.kind === 'no_show'
      ? {
          kind: rawForfeit.kind as 'admin_award' | 'no_show',
          forfeitingTeamName: nameForTeamId(rawForfeit.forfeiting_team_id),
          reason: typeof rawForfeit.reason === 'string' ? rawForfeit.reason : null,
          winnerTeamName: nameForTeamId(match.winner_team_id),
        }
      : null

  const normalizedMapsWithForfeitNames = normalizedMaps.map((m) => ({
    ...m,
    forfeit: m.forfeit
      ? {
          forfeiting_team_id: m.forfeit.forfeiting_team_id,
          label: m.forfeit.label,
          forfeiting_team_name: nameForTeamId(m.forfeit.forfeiting_team_id),
        }
      : null,
  }))

  type MapStatRow = (typeof normalizedMapsWithForfeitNames)[number]['stats'][number]
  const totalByPlayer = new Map<string, MapStatRow[]>()
  for (const map of normalizedMapsWithForfeitNames) {
    if (map.is_voided) continue
    for (const row of map.stats) {
      const key = normalizePlayerKey(row.team_id, row.profile_id, row.player_name)
      const current = totalByPlayer.get(key) ?? []
      current.push(row)
      totalByPlayer.set(key, current)
    }
  }

  /** Clutch wins and attempts, each keyed by how many opponents were alive. */
  type ClutchBreakdown = {
    won: Record<string, number>
    attempted: Record<string, number>
  }

  /** Advanced-stat row shape, as loaded from `player_match_map_stats`. */
  type AdvancedRow = {
    mk_2k: number | null
    mk_3k: number | null
    mk_4k: number | null
    mk_5k: number | null
    mk_6k: number | null
    mk_7k: number | null
    clutches_won: number | null
    clutches_attempted: number | null
    puuid: string | null
    duels: Record<string, number> | null
    clutch_breakdown: ClutchBreakdown | null
  }

  /**
   * Series totals for the stats only the Riot import records.
   *
   * Counts add up; the duel map and clutch breakdown are merged key by key.
   * A stat null on every map stays null, so a CSV-imported series shows a dash
   * instead of claiming nobody ever got an ace.
   */
  function sumAdvanced(rows: AdvancedRow[]) {
    const addCounts = (key: keyof AdvancedRow) => {
      const present = rows.map((row) => row[key] as number | null).filter((v) => v !== null)
      return present.length > 0 ? present.reduce((a, b) => a + b, 0) : null
    }

    const mergeDuels = () => {
      const merged: Record<string, number> = {}
      let sawAny = false
      for (const row of rows) {
        if (!row.duels) continue
        sawAny = true
        for (const [k, v] of Object.entries(row.duels)) merged[k] = (merged[k] ?? 0) + v
      }
      return sawAny ? merged : null
    }

    /** `{ won, attempted }`, each keyed 1–5, summed across the maps. */
    const mergeClutchBreakdown = (): ClutchBreakdown | null => {
      const merged: ClutchBreakdown = { won: {}, attempted: {} }
      let sawAny = false
      for (const row of rows) {
        const value = row.clutch_breakdown
        if (!value) continue
        sawAny = true
        for (const half of ['won', 'attempted'] as const) {
          for (const [size, count] of Object.entries(value[half] ?? {})) {
            merged[half][size] = (merged[half][size] ?? 0) + count
          }
        }
      }
      return sawAny ? merged : null
    }

    return {
      mk_2k: addCounts('mk_2k'),
      mk_3k: addCounts('mk_3k'),
      mk_4k: addCounts('mk_4k'),
      mk_5k: addCounts('mk_5k'),
      mk_6k: addCounts('mk_6k'),
      mk_7k: addCounts('mk_7k'),
      clutches_won: addCounts('clutches_won'),
      clutches_attempted: addCounts('clutches_attempted'),
      // The same player keeps one puuid across the series.
      puuid: rows.find((row) => row.puuid)?.puuid ?? null,
      duels: mergeDuels(),
      clutch_breakdown: mergeClutchBreakdown(),
    }
  }

  const totalStats = Array.from(totalByPlayer.values()).map((rows) => ({
    profile_id: rows[0].profile_id,
    team_id: rows[0].team_id,
    // Sub status is per player, constant across their maps.
    is_sub: rows[0].is_sub,
    player_name: rows[0].player_name,
    profile_name: rows[0].profile_name,
    agents: Array.from(
      new Set(
        rows
          .flatMap((row) => String(row.agents ?? '').split(/\s+/))
          .map((value) => value.trim())
          .filter(Boolean)
      )
    ).join(' '),
    acs: average(rows.map((row) => row.acs)),
    kills: sum(rows.map((row) => row.kills)),
    deaths: sum(rows.map((row) => row.deaths)),
    assists: sum(rows.map((row) => row.assists)),
    kd: sum(rows.map((row) => row.kills)) / Math.max(sum(rows.map((row) => row.deaths)), 1),
    adr: weightedAverage(rows, 'adr', 'rounds'),
    kast_pct: weightedAverage(rows, 'kast_pct', 'rounds'),
    hs_pct: average(rows.map((row) => row.hs_pct)),
    econ_rating: average(rows.map((row) => row.econ_rating)),
    fk: sum(rows.map((row) => row.fk)),
    fd: sum(rows.map((row) => row.fd)),
    kpg: sum(rows.map((row) => row.kills)) / Math.max(rows.length, 1),
    kpr: sum(rows.map((row) => row.kills)) / Math.max(sum(rows.map((row) => row.rounds)), 1),
    dpg: sum(rows.map((row) => row.deaths)) / Math.max(rows.length, 1),
    dpr: sum(rows.map((row) => row.deaths)) / Math.max(sum(rows.map((row) => row.rounds)), 1),
    apg: sum(rows.map((row) => row.assists)) / Math.max(rows.length, 1),
    apr: sum(rows.map((row) => row.assists)) / Math.max(sum(rows.map((row) => row.rounds)), 1),
    fkpg: sum(rows.map((row) => row.fk)) / Math.max(rows.length, 1),
    fdpg: sum(rows.map((row) => row.fd)) / Math.max(rows.length, 1),
    plants_per_game: sum(rows.map((row) => row.plants)) / Math.max(rows.length, 1),
    defuses_per_game: sum(rows.map((row) => row.defuses)) / Math.max(rows.length, 1),
    // Advanced stats add across maps rather than averaging — a series 5K count
    // is how many aces there were, not aces per map. Stays null when no map
    // recorded them, so "not counted" survives the aggregation.
    ...sumAdvanced(rows),
  }))

  const hasRealStats = totalStats.length > 0

  const legacyFallback = importedVetoLines(matchMeta)
  const [comments, seeds, vetoRead, mapLookup] = await Promise.all([
    commentsRequest,
    seedsRequest,
    vetoRequest,
    vetoRequest.then((state) =>
      state?.veto ||
      state?.completed ||
      (state?.legacy ?? legacyFallback).length ||
      normalizedMapsWithForfeitNames.some((map) => map.map_name)
        ? getValorantMapLookup()
        : new Map()
    ),
  ])

  const vetoState = vetoRead && { revision: vetoRead.revision, veto: vetoRead.veto }
  const vetoArt = Object.fromEntries(
    (vetoState?.veto?.pool ?? []).map((map) => [map, mapThumbFor(mapLookup, map)])
  )
  const teamNames = [match.team_a, match.team_b].flat()
  const mapVetoes = vetoRead?.completed
    ? resolveVetoActions(
        vetoRead.completed,
        (id) => teamNames.find((team) => team?.id === id)?.name ?? 'Team',
        mapLookup
      )
    : (vetoRead?.legacy ?? legacyFallback).map((line) => parseVetoLine(line, mapLookup))
  const mapsWithArt = normalizedMapsWithForfeitNames.map((map) => ({
    ...map,
    map_image: mapThumbFor(mapLookup, map.map_name),
  }))

  // Link preview: the score once played, otherwise when it is on.
  const metaTeamA = Array.isArray(match.team_a) ? match.team_a[0] : match.team_a
  const metaTeamB = Array.isArray(match.team_b) ? match.team_b[0] : match.team_b
  const nameA = metaTeamA?.name ?? 'TBD'
  const nameB = metaTeamB?.name ?? 'TBD'
  const played = match.status === 'completed'
  const winner =
    match.winner_team_id === match.team_a_id
      ? metaTeamA
      : match.winner_team_id === match.team_b_id
        ? metaTeamB
        : null
  const mapScores = mapsWithArt
    .filter((m) => m.map_name && m.team_a_rounds != null && m.team_b_rounds != null)
    .map((m) => `${m.map_name} ${m.team_a_rounds}–${m.team_b_rounds}`)
    .join(', ')
  const meta: PageMeta = {
    title: played
      ? `${nameA} ${match.team_a_score}–${match.team_b_score} ${nameB}`
      : `${nameA} vs ${nameB}`,
    description: joinDescription([
      played
        ? winner
          ? `${winner.name} won ${Math.max(match.team_a_score, match.team_b_score)}–${Math.min(match.team_a_score, match.team_b_score)}`
          : 'Final'
        : match.status === 'cancelled'
          ? 'Cancelled'
          : match.status === 'live'
            ? 'Live now'
            : (leagueTime(match.scheduled_at) ?? 'Time TBD'),
      played && mapScores,
      (matchMeta?.designation as string | null) ?? null,
      !played && streams?.length ? 'Streamed' : null,
    ]),
    // The generated scorecard (/og/match/[id].png). The `v` changes with the
    // result so Discord fetches a fresh image instead of a cached older card.
    image: `/og/match/${match.id}.png?v=${match.status}-${match.team_a_score}-${match.team_b_score}`,
    largeImage: true,
  }

  // The page needs only the parts of `metadata` picked out below.
  const { metadata: _metadata, ...matchFields } = match

  return {
    meta,
    siteVeto: vetoRead?.completed
      ? ('complete' as const)
      : vetoRead?.hasRun
        ? ('unfinished' as const)
        : null,
    comments,
    seeds,
    vetoState,
    vetoArt,
    // Not awaited: it streams in after the page. Only unfinished matches have one.
    preview: hasRealStats ? null : previewRequest,
    match: {
      ...matchFields,
      team_a: match.team_a
        ? {
            ...(Array.isArray(match.team_a) ? match.team_a[0] : match.team_a),
            logo_url: getTeamLogoUrl(Array.isArray(match.team_a) ? match.team_a[0] : match.team_a),
          }
        : null,
      team_b: match.team_b
        ? {
            ...(Array.isArray(match.team_b) ? match.team_b[0] : match.team_b),
            logo_url: getTeamLogoUrl(Array.isArray(match.team_b) ? match.team_b[0] : match.team_b),
          }
        : null,
      streams: streams ?? [],
      vod_url: match.metadata?.youtube_vod_url ?? null,
      designation: (matchMeta?.designation as string | null) ?? null,
      // Admin-only flag: an unfiled match is skipped by stage-filtered stat batches.
      missing_stage: isAdmin && resolveMatchStageKey(match.stage, matchMeta?.designation) === null,
      map_vetoes: mapVetoes,
      maps: mapsWithArt,
      forfeit_display: forfeitDisplay,
      total_stats: totalStats,
      has_real_stats: hasRealStats,
      // Admin panel shows the current forced overrides; the effective sub badge
      // for everyone else rides on each stat row's is_sub.
      sub_overrides: isAdmin ? subOverrides : [],
    },
  }
}
