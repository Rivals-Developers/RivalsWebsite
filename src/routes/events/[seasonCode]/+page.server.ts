import { error } from '@sveltejs/kit'
import { cardVersion, joinDescription, type PageMeta } from '#lib/meta.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { cacheForGuests } from '#lib/server/cache.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import {
  buildPickemSlots,
  getPickemResults,
  getPublishedPickemContextBySeasonId,
} from '#lib/server/pickems.ts'
import { safeNumber } from '#lib/server/parse.ts'
import { loadCommentThread } from '#lib/server/comments/index.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { getSeasonLogoUrl } from '#lib/server/seasons/logo.ts'
import { loadLegacyBracket } from '#lib/server/seasons/legacyBracket.ts'
import { FIXED_PLAYOFF_PLACEMENTS } from '#lib/server/seasons/fixedPlacements.ts'
import { getSeasonSeeds } from '#lib/server/seasons/seeds.ts'
import { loadBracketSeries, type BracketSeries } from '#lib/server/seasons/bracket.ts'
import { isUnreachableError } from '#lib/server/supabase/unreachable.ts'
import {
  getValorantMapLookup,
  resolveMapPool,
  type MapPoolEntry,
} from '#lib/server/valorant/maps.ts'
import { resolveSeasonProfile } from '#lib/seasons/profile.ts'
import { resolveMapPool as resolveSeasonMapPool, resolveRetiredMaps } from '#lib/seasons/mapPool.ts'
import { resolveSeasonMvp } from '#lib/seasons/mvp.ts'
import { pickStandingsBatch } from '#lib/server/leaderboard/batch.ts'
import { loadSeasonGuide } from '#lib/server/seasons/guide.ts'

type TeamRel = { id: string; name: string; tag?: string | null; logo_path?: string | null }
type ProfileRel = { id: string; display_name: string | null }

function firstRel<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null
  return Array.isArray(value) ? (value[0] ?? null) : value
}

type LoadInput = { params: { seasonCode: string }; locals: App.Locals }

export const load = (input: LoadInput) =>
  cacheForGuests(input.locals.user, `event:${input.params.seasonCode}`, () => loadEvent(input))

async function loadEvent({ params, locals }: LoadInput) {
  const isAdmin = locals.user?.role === 'admin'

  const { data: season, error: seasonError } = await supabaseAdmin
    .from('seasons')
    .select(
      `
      id,
      code,
      name,
      kind,
      starts_on,
      ends_on,
      is_active,
      calculator_opens_at,
      summary,
      metadata,
      logo_path,
      winner_team_id,
      runner_up_team_id,
      third_place_team_id,
      mvp_profile_id,
      final_leaderboard_batch_id,
      winner:teams!seasons_winner_team_id_fkey (id, name, tag, logo_path),
      runner_up:teams!seasons_runner_up_team_id_fkey (id, name, tag, logo_path),
      third_place:teams!seasons_third_place_team_id_fkey (id, name, tag, logo_path),
      mvp:profiles!seasons_mvp_profile_id_fkey (id, display_name)
    `
    )
    .eq('code', params.seasonCode)
    .maybeSingle()

  // A transport failure is not a missing season — reporting 404 for an outage
  // tells the visitor the event was deleted.
  if (isUnreachableError(seasonError)) {
    throw error(503, 'Could not reach the server. This is usually temporary — try again shortly.')
  }
  if (seasonError || !season) throw error(404, 'Season not found')

  // Teams, matches, and the leaderboard snapshot all scope to this season.
  const [{ data: teamRows }, { data: matchRows }] = await Promise.all([
    supabaseAdmin
      .from('teams')
      .select('id, name, tag, logo_path, status, created_at')
      .eq('season_id', season.id)
      .eq('approval_status', 'approved')
      .order('name', { ascending: true }),
    supabaseAdmin
      .from('matches')
      .select(
        `
        id,
        status,
        best_of,
        scheduled_at,
        ended_at,
        team_a_score,
        team_b_score,
        winner_team_id,
        metadata,
        team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
        team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path)
      `
      )
      .eq('season_id', season.id)
      .eq('approval_status', 'approved')
      .neq('status', 'cancelled')
      .order('scheduled_at', { ascending: false, nullsFirst: false }),
  ])

  const teams = (teamRows ?? []).map((team) => ({
    id: team.id,
    name: team.name,
    tag: team.tag ?? null,
    logo_url: getTeamLogoUrl(team),
    // Teams are season-scoped, so a disbanded team here folded during this event.
    disbanded: team.status === 'disbanded',
  }))

  // The bracket lives in the season's pick'em event. Its teams are looked up by
  // id and may include teams from other seasons (brackets configured before
  // season-scoping), so start the map from the roster and backfill anything the
  // bracket references but the roster is missing.
  const pickemCtx = await getPublishedPickemContextBySeasonId(season.id)
  const isBracketEvent = pickemCtx.event?.format === 'bracket' && pickemCtx.matches.length > 0

  const teamMap: Record<string, (typeof teams)[number]> = {}
  for (const team of teams) teamMap[team.id] = team
  // Pick'em-context teams are already normalized with logo urls.
  for (const team of pickemCtx.teams) {
    if (!teamMap[team.id]) {
      teamMap[team.id] = {
        id: team.id,
        name: team.name,
        tag: team.tag,
        logo_url: team.logo_url ?? null,
        disbanded: false,
      }
    }
  }

  /**
   * The bracket's winners come from the real matches behind its slots,
   * not from the admin-resolved winners — those are only filled in for games
   * decided before the pick'em opened, so on their own they leave most of an
   * already-played bracket showing TBD. `buildPickemSlots` layers the resolved
   * winners on top, so an explicit admin resolution still wins over a link.
   */
  const pickemResults =
    isBracketEvent && pickemCtx.event
      ? await getPickemResults(pickemCtx.event, pickemCtx.matches)
      : null
  const linkedResults = pickemResults?.linkedResults ?? {}

  let bracketSlots =
    isBracketEvent && pickemCtx.event
      ? buildPickemSlots(pickemCtx.event, pickemCtx.matches, { picks: {} }, linkedResults)
      : []

  // Seeds and playoff-team count come from the new pick'em event by default.
  // Only seeds 1–4 are stored; getSeasonSeeds derives 5–8 from the picked
  // opponents, so every bracket team carries a seed like on the pick'em page.
  let bracketSeeds: Record<string, number> = pickemCtx.event ? await getSeasonSeeds(season.id) : {}
  // Teams in the bracket — how many made playoffs. Only the top seeds are
  // seeded, so count the teams the slots hold rather than the seeds.
  let bracketTeamCount = new Set(
    bracketSlots.flatMap((slot) => [slot.teamAId, slot.teamBId]).filter(Boolean)
  ).size

  /**
   * Fallback for archived seasons: their bracket predates the pick'em rework and
   * still lives in `seasons.metadata`, not the pick'em tables. When the new
   * pick'em has no bracket, rebuild the archived one from that metadata so it
   * keeps displaying.
   */
  if (bracketSlots.length === 0) {
    const legacy = await loadLegacyBracket(season.metadata)
    if (legacy) {
      bracketSlots = legacy.slots
      bracketSeeds = legacy.seeds
      bracketTeamCount = legacy.teamCount
    }
  }

  /**
   * Seasons whose playoffs the bracket cannot draw carry a hard-coded result
   * instead: each playoff team's final place, shown as a results table.
   */
  const fixed = bracketSlots.length === 0 ? FIXED_PLAYOFF_PLACEMENTS[season.code ?? ''] : undefined
  if (fixed) bracketTeamCount = fixed.size
  const fixedPlacementRows = fixed
    ? Object.entries(fixed.places)
        .map(([teamId, place]) => ({ teamId, ...place }))
        .filter((row) => row.start <= fixed.size)
        .sort((a, b) => a.start - b.start)
    : []

  // Linked matches may reference teams neither the roster nor the seeds list, so
  // backfill any slot team still missing from the map to avoid TBD labels.
  const missingSlotTeamIds = Array.from(
    new Set(
      bracketSlots
        .flatMap((slot) => [slot.teamAId, slot.teamBId])
        .concat(fixedPlacementRows.map((row) => row.teamId))
        .filter((id): id is string => Boolean(id) && !teamMap[id!])
    )
  )
  if (missingSlotTeamIds.length > 0) {
    const { data: extraTeams } = await supabaseAdmin
      .from('teams')
      .select('id, name, tag, logo_path')
      .in('id', missingSlotTeamIds)
    for (const team of extraTeams ?? []) {
      teamMap[team.id] = {
        id: team.id,
        name: team.name,
        tag: team.tag ?? null,
        logo_url: getTeamLogoUrl(team),
        disbanded: false,
      }
    }
  }

  const matches = (matchRows ?? []).map((match) => {
    const teamA = firstRel(match.team_a as TeamRel | TeamRel[] | null)
    const teamB = firstRel(match.team_b as TeamRel | TeamRel[] | null)
    return {
      id: match.id,
      status: match.status,
      best_of: match.best_of,
      scheduled_at: match.scheduled_at,
      team_a_score: match.team_a_score,
      team_b_score: match.team_b_score,
      winner_team_id: match.winner_team_id,
      designation: (match.metadata as Record<string, unknown> | null)?.designation ?? null,
      team_a: teamA
        ? {
            id: teamA.id,
            name: teamA.name,
            tag: teamA.tag ?? null,
            logo_url: getTeamLogoUrl(teamA),
          }
        : null,
      team_b: teamB
        ? {
            id: teamB.id,
            name: teamB.name,
            tag: teamB.tag ?? null,
            logo_url: getTeamLogoUrl(teamB),
          }
        : null,
    }
  })

  /**
   * The real series behind each bracket slot, so cards show the score and open
   * the match. A pick'em bracket knows its matches (linked or detected) and
   * reads scores through the shared loader. A legacy bracket stores only teams
   * and winners, so its series are inferred from this season's matches: they
   * arrive newest first, so the first completed series between the slot's two
   * teams won by the slot's winner is the playoff one rather than an earlier
   * regular-season meeting. Each match backs at most one slot.
   */
  let bracketMatchIds: Record<string, string> = {}
  let bracketSeries: Record<string, BracketSeries> = {}
  if (pickemResults && Object.keys(pickemResults.sourceMatchIds).length > 0) {
    bracketMatchIds = pickemResults.sourceMatchIds
    bracketSeries = await loadBracketSeries(bracketSlots, bracketMatchIds)
  } else {
    const used = new Set<string>()
    for (const slot of bracketSlots) {
      const { teamAId: a, teamBId: b, winnerId } = slot
      if (!a || !b || !winnerId) continue
      const match = matches.find(
        (m) =>
          !used.has(m.id) &&
          m.status === 'completed' &&
          m.winner_team_id === winnerId &&
          ((m.team_a?.id === a && m.team_b?.id === b) || (m.team_a?.id === b && m.team_b?.id === a))
      )
      if (!match) continue
      used.add(match.id)
      const row = (matchRows ?? []).find((r) => r.id === match.id)
      const meta = (row?.metadata as Record<string, unknown> | null) ?? {}
      const aIsA = match.team_a?.id === a
      bracketMatchIds[slot.id] = match.id
      bracketSeries[slot.id] = {
        a: aIsA ? match.team_a_score : match.team_b_score,
        b: aIsA ? match.team_b_score : match.team_a_score,
        // Archived seasons' ended_at is the import time, not the play date.
        at: match.scheduled_at ?? row?.ended_at ?? null,
        forfeit: Boolean(meta.forfeit),
      }
    }
  }

  // Final standings: use the pinned batch when set, otherwise the newest
  // leaderboard import *belonging to this season* so in-progress seasons still
  // show a table.
  let leaderboard: Array<{
    rank: number
    points: number
    wins: number
    losses: number
    team: { id: string; name: string; tag: string | null; logo_url: string | null } | null
  }> = []
  let leaderboardLabel: string | null = null

  let batchId = season.final_leaderboard_batch_id as string | null
  if (!batchId) {
    /**
     * Which batches are this season's is decided by the season of the teams in
     * them, not by `stat_import_batches.season_id` — that column is NULL on the
     * Google Sheets imports, which are the most recent standings we have. It is
     * also not enough to just take the newest batch overall: doing that showed
     * Season 4's table on every event page, because every leaderboard import in
     * the database so far belongs to Season 4.
     */
    const { data: seasonEntries } = await supabaseAdmin
      .from('leaderboard_entries')
      .select('import_batch_id, teams:teams!leaderboard_entries_team_id_fkey!inner (season_id)')
      .eq('teams.season_id', season.id)
      .not('import_batch_id', 'is', null)

    const candidateIds = Array.from(
      new Set((seasonEntries ?? []).map((entry) => entry.import_batch_id as string))
    )

    if (candidateIds.length > 0) {
      const { data: candidateBatches } = await supabaseAdmin
        .from('stat_import_batches')
        .select('id, display_name, metadata')
        .in('id', candidateIds)
        .filter('metadata->>import_type', 'eq', 'leaderboard_entries')
        .eq('status', 'applied')
        .order('created_at', { ascending: false })
      // Calculated standings first, the newest import as the fallback.
      const latestBatch = pickStandingsBatch(candidateBatches ?? [])
      batchId = latestBatch?.id ?? null
      leaderboardLabel = latestBatch
        ? (latestBatch.metadata?.display_name ?? latestBatch.display_name ?? 'Latest standings')
        : null
    }
  } else {
    const { data: pinnedBatch } = await supabaseAdmin
      .from('stat_import_batches')
      .select('id, display_name, metadata')
      .eq('id', batchId)
      .maybeSingle()
    leaderboardLabel = pinnedBatch
      ? (pinnedBatch.metadata?.display_name ?? pinnedBatch.display_name ?? 'Final standings')
      : null
  }

  if (batchId) {
    const { data: entries } = await supabaseAdmin
      .from('leaderboard_entries')
      .select(
        `
        rank,
        points,
        wins,
        losses,
        teams:teams!leaderboard_entries_team_id_fkey (id, name, tag, logo_path)
        `
      )
      .eq('import_batch_id', batchId)
      .order('rank', { ascending: true, nullsFirst: false })
      .order('points', { ascending: false })

    leaderboard = (entries ?? []).map((entry) => {
      const team = firstRel(entry.teams as TeamRel | TeamRel[] | null)
      return {
        rank: safeNumber(entry.rank),
        points: safeNumber(entry.points),
        wins: safeNumber(entry.wins),
        losses: safeNumber(entry.losses),
        team: team
          ? { id: team.id, name: team.name, tag: team.tag ?? null, logo_url: getTeamLogoUrl(team) }
          : null,
      }
    })
  }

  // Presentation profile — which sections show and any outbound links. Rivals
  // events carry no profile and default to everything on, unchanged from before.
  const profile = resolveSeasonProfile(season.metadata as Record<string, unknown> | null)

  const viewerProfileId = await getViewerProfileId(locals.user)
  // Skip the comment thread entirely when the event hides it (e.g. an external
  // event where visitors aren't expected to log in to post).
  const comments = profile.sections.comments
    ? await loadCommentThread('season', season.id, {
        includeReportCounts: isAdmin,
        viewerProfileId,
      })
    : null

  // Map pool: the season's maps resolved to valorant-api art, with maps that
  // have rotated out (still part of the season, skipped by the veto) marked.
  // Only fetch the art list when a pool is actually set.
  const seasonMetadata = season.metadata as Record<string, unknown> | null
  const mapPoolNames = resolveSeasonMapPool(seasonMetadata)
  let mapPool: (MapPoolEntry & { retired: boolean })[] = []
  if (mapPoolNames.length > 0) {
    const mapLookup = await getValorantMapLookup()
    const retired = new Set(resolveRetiredMaps(seasonMetadata))
    mapPool = resolveMapPool(mapPoolNames, mapLookup).map((entry, i) => ({
      ...entry,
      retired: retired.has(mapPoolNames[i]),
    }))
  }

  const winner = firstRel(season.winner as TeamRel | TeamRel[] | null)
  const runnerUp = firstRel(season.runner_up as TeamRel | TeamRel[] | null)
  const thirdPlace = firstRel(season.third_place as TeamRel | TeamRel[] | null)
  const mvp = firstRel(season.mvp as unknown as ProfileRel | ProfileRel[] | null)

  // Link preview: the podium once it is decided, otherwise what the event is.
  const seasonMvp = resolveSeasonMvp(mvp, season.metadata)
  const seasonName = String(season.name ?? 'Event').replace(/\s+/g, ' ')
  const meta: PageMeta = {
    title: seasonName,
    description: winner
      ? joinDescription([
          `Champion: ${winner.name}`,
          runnerUp ? `Runner-up: ${runnerUp.name}` : null,
          seasonMvp ? `MVP: ${seasonMvp.name}` : null,
        ])
      : joinDescription([
          (season.summary as string | null) ?? null,
          teams.length ? `${teams.length} teams` : null,
          season.is_active ? 'In progress' : null,
        ]),
    // The generated card (/og/event/[code].png): podium and MVP, or the
    // season's status. The `v` changes with it, so Discord fetches a fresh image.
    image: `/og/event/${encodeURIComponent(season.code)}.png?v=${cardVersion([
      seasonName,
      season.logo_path,
      winner?.id,
      runnerUp?.id,
      thirdPlace?.id,
      seasonMvp?.name,
      teams.length,
      season.is_active,
      season.starts_on,
    ])}`,
    largeImage: true,
  }

  return {
    meta,
    season: {
      id: season.id,
      code: season.code,
      name: season.name,
      kind: season.kind === 'external' ? 'external' : 'rivals',
      starts_on: season.starts_on,
      ends_on: season.ends_on,
      is_active: season.is_active,
      summary: season.summary ?? null,
      logo_url: getSeasonLogoUrl(season),
      winner: winner
        ? {
            id: winner.id,
            name: winner.name,
            tag: winner.tag ?? null,
            logo_url: getTeamLogoUrl(winner),
          }
        : null,
      runner_up: runnerUp
        ? {
            id: runnerUp.id,
            name: runnerUp.name,
            tag: runnerUp.tag ?? null,
            logo_url: getTeamLogoUrl(runnerUp),
          }
        : null,
      third_place: thirdPlace
        ? {
            id: thirdPlace.id,
            name: thirdPlace.name,
            tag: thirdPlace.tag ?? null,
            logo_url: getTeamLogoUrl(thirdPlace),
          }
        : null,
      mvp: resolveSeasonMvp(mvp, season.metadata),
      map_pool: mapPool,
    },
    teams,
    matches,
    leaderboard,
    leaderboardLabel,
    bracket: {
      slots: bracketSlots,
      teams: teamMap,
      teamCount: bracketTeamCount,
      // Seed number keyed by team id, for display in the bracket.
      seeds: bracketSeeds,
      // The real match and series score behind each slot, keyed by slot id.
      matchIds: bracketMatchIds,
      series: bracketSeries,
      // Final places for a season with a hard-coded result instead of a bracket.
      placements: fixedPlacementRows.map((row) => ({
        start: row.start,
        end: row.end,
        team: teamMap[row.teamId] ?? null,
      })),
    },
    comments,
    profile,
    guide: await loadSeasonGuide(season, { isAdmin }),
    viewer: { isAdmin, profileId: viewerProfileId },
  }
}
