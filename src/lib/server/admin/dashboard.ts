import { membershipRoles } from '#lib/teams/roles.ts'
import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { getSeasonLogoUrl } from '#lib/server/seasons/logo.ts'
import { getStandingsRanksForSeasons } from '#lib/server/leaderboard/ranks.ts'
import { getPickemContextBySeasonId, getPickemResults } from '#lib/server/pickems.ts'
import { getValorantMapList } from '#lib/server/valorant/maps.ts'
import { fetchCompetitiveMapRotation } from '#lib/server/riot/henrik.ts'
import type { MatchStreamRow } from '#lib/server/db-rows.ts'
import { NO_SEASON } from '#lib/admin/view.ts'
import { savedSisterPairs } from '#lib/rolling-pickems.ts'
import type { PickemSeed } from '#lib/pickems.ts'
import { hasStageBrackets, topSeedsFromSwiss } from '#lib/seasons/stage-brackets.ts'
import { loadStageBrackets } from '#lib/server/seasons/stage-brackets.ts'

/*
 * Reads behind the admin dashboard, shared by the page's first load and the
 * `/api/admin/*` endpoints its Refresh button and tabs call, so both always
 * show the same rows. Loaders throw on a database error; the page decides
 * which failures to tolerate.
 */

export const SEASON_COLUMNS = `
  id,
  code,
  name,
  kind,
  starts_on,
  ends_on,
  is_active,
  signups_open,
  calculator_opens_at,
  metadata,
  logo_path,
  summary,
  winner_team_id,
  runner_up_team_id,
  third_place_team_id,
  mvp_profile_id,
  champion_clip_url,
  final_leaderboard_batch_id,
  created_at
`

function fail(what: string, cause: { message?: string }): never {
  console.error(`Error loading ${what}:`, cause)
  throw error(500, `Failed to load ${what}`)
}

/** Every season, active first, with the results columns the edit form saves back. */
export async function listAdminSeasons() {
  const { data, error: loadError } = await supabaseAdmin
    .from('seasons')
    .select(SEASON_COLUMNS)
    .order('is_active', { ascending: false })
    .order('starts_on', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
  if (loadError) fail('seasons', loadError)
  // Storage URLs can only be built server-side, so resolve them here.
  return (data ?? []).map((season) => ({ ...season, logo_url: getSeasonLogoUrl(season) }))
}

type MembershipRow = {
  id: number
  profile_id: string | null
  player_name: string | null
  role: string
  metadata: unknown
  profiles: { display_name: string | null } | { display_name: string | null }[] | null
}

/**
 * Pending and approved teams with their active rosters. `seasonId` is a season
 * id, `NO_SEASON` for teams filed under none, or empty for every season.
 */
export async function listAdminTeams(seasonId?: string | null) {
  let query = supabaseAdmin
    .from('teams')
    .select(
      `
      id,
      name,
      tag,
      logo_path,
      metadata,
      status,
      discord_role_id,
      season_id,
      approval_status,
      approval_notes,
      created_at,
      profiles!teams_submitted_by_profile_id_fkey (
        id,
        display_name
      ),
      team_memberships (
        id,
        profile_id,
        player_name,
        role,
        metadata,
        profiles!team_memberships_profile_id_fkey (display_name)
      )
    `
    )
    .in('approval_status', ['pending', 'approved'])
    .eq('team_memberships.is_active', true)
    .is('team_memberships.left_at', null)

  if (seasonId === NO_SEASON) query = query.is('season_id', null)
  else if (seasonId) query = query.eq('season_id', seasonId)

  const { data, error: loadError } = await query.order('created_at', { ascending: false })
  if (loadError) fail('teams', loadError)

  return (data ?? []).map(({ team_memberships, ...team }) => {
    const roster = ((team_memberships ?? []) as MembershipRow[]).map((row) => ({
      membership_id: row.id,
      profile_id: row.profile_id,
      player_name: row.player_name ?? null,
      role: row.role,
      roles: membershipRoles(row),
      display_name: [row.profiles].flat()[0]?.display_name ?? null,
    }))
    const captain = roster.find((player) => player.role === 'captain')
    return {
      ...team,
      logo_url: getTeamLogoUrl(team),
      captain_profile: captain ? { display_name: captain.display_name } : null,
      roster_count: roster.length,
      roster,
    }
  })
}

/** Every approved team's name and season, for pickers that span seasons. */
export async function listSeasonTeams() {
  const { data, error: loadError } = await supabaseAdmin
    .from('teams')
    .select('id, name, tag, season_id')
    .eq('approval_status', 'approved')
    .order('name', { ascending: true })
  if (loadError) fail('teams for season pickers', loadError)
  return data ?? []
}

type StreamRow = MatchStreamRow & { created_at: string }

/** Matches with their streams, soonest first. `seasonId` as in `listAdminTeams`. */
export async function listAdminMatches(seasonId?: string | null) {
  const { data, error: loadError } = await fetchAllRowsResult(() => {
    let query = supabaseAdmin.from('matches').select(
      `
      id,
      season_id,
      stage,
      status,
      approval_status,
      best_of,
      scheduled_at,
      ended_at,
      metadata,
      discord_review,
      team_a_id,
      team_b_id,
      winner_team_id,
      team_a_score,
      team_b_score,
      team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
      team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path),
      match_streams (id, match_id, platform, stream_url, is_primary, status, metadata, created_at)
    `
    )
    if (seasonId === NO_SEASON) query = query.is('season_id', null)
    else if (seasonId) query = query.eq('season_id', seasonId)

    return query
      .order('scheduled_at', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .order('id')
  })
  if (loadError) fail('matches', loadError)

  const withLogo = <T extends { logo_path: string | null }>(value: T | T[] | null) => {
    const team = Array.isArray(value) ? value[0] : value
    return team ? { ...team, logo_url: getTeamLogoUrl(team) } : null
  }

  return data.map(({ match_streams, ...match }) => ({
    ...match,
    team_a: withLogo(match.team_a),
    team_b: withLogo(match.team_b),
    // The primary stream first, then the order they were added in.
    streams: ((match_streams ?? []) as StreamRow[])
      .toSorted(
        (a, b) =>
          Number(b.is_primary) - Number(a.is_primary) ||
          Date.parse(a.created_at) - Date.parse(b.created_at)
      )
      .map(({ created_at: _createdAt, ...stream }) => stream as MatchStreamRow),
    vod_url: match.metadata?.youtube_vod_url ?? null,
    designation: match.metadata?.designation ?? null,
  }))
}

/** Every season's matches, light enough for the pick'em match links. */
async function listSeasonMatches() {
  const { data, error: loadError } = await fetchAllRowsResult(() =>
    supabaseAdmin
      .from('matches')
      .select(
        `
        id,
        season_id,
        scheduled_at,
        team_a_id,
        team_b_id,
        team_a:teams!matches_team_a_id_fkey (id, name, tag),
        team_b:teams!matches_team_b_id_fkey (id, name, tag)
      `
      )
      .order('scheduled_at', { ascending: true, nullsFirst: false })
      .order('id')
  )
  if (loadError) fail('matches for pick’em links', loadError)
  return data
}

/** Standings rank per team, so the Pick'em tab can prefill the top seeds. */
async function pickemStandings(): Promise<Record<string, number>> {
  try {
    const teams = await listSeasonTeams()
    return await getStandingsRanksForSeasons([
      ...new Set(teams.map((team) => team.season_id).filter(Boolean)),
    ])
  } catch (err) {
    console.error('Error fetching standings for pick’em seeds:', err)
    return {}
  }
}

/**
 * Seeds 1–4 from the 1-4 Swiss, for every season that plays one. Such a season
 * is listed even with no seed settled, so the tab never falls back to its standings.
 */
async function swissTopSeeds(): Promise<Record<string, PickemSeed[]>> {
  const { data, error: loadError } = await supabaseAdmin.from('seasons').select('id, metadata')
  if (loadError) fail('seasons for pick’em seeds', loadError)
  const seasons = (data ?? []).filter((season) => hasStageBrackets(season.metadata))
  return Object.fromEntries(
    await Promise.all(
      seasons.map(async ({ id }) => {
        // The team count only sizes the LCQ, which isn't read here.
        const stages = await loadStageBrackets(id as string, 0)
        return [id as string, topSeedsFromSwiss(stages)] as const
      })
    )
  )
}

/**
 * The real match auto-detected for each saved bracket slot, so the editor can
 * show what the results read from and an admin only overrides a misfiled one.
 */
async function detectedMatchIds(seasonId: string): Promise<Record<string, string>> {
  try {
    const context = await getPickemContextBySeasonId(seasonId, 'bracket')
    if (!context.event) return {}
    return (await getPickemResults(context.event, context.matches)).sourceMatchIds
  } catch (err) {
    console.error('Error detecting pick’em results:', err)
    return {}
  }
}

async function listPickems() {
  const { data, error: loadError } = await supabaseAdmin.from('pickem_events').select(
    `id, season_id, format, title, status, lock_at, config,
       pickem_matches (slot_key, group_key, sort_order, label, points, team_a_id, team_b_id, feed_a, feed_b, linked_match_id, actual_winner_id)`
  )
  if (loadError) fail('pick’em events', loadError)

  return Promise.all(
    (data ?? []).map(async (row) => {
      const config =
        row.config && typeof row.config === 'object' ? (row.config as Record<string, unknown>) : {}
      const matches = ((row.pickem_matches ?? []) as Array<Record<string, unknown>>)
        .map((m) => ({
          slotKey: m.slot_key as string,
          groupKey: (m.group_key as string) ?? '',
          sortOrder: (m.sort_order as number) ?? 0,
          label: (m.label as string) ?? '',
          points: (m.points as number) ?? 1,
          teamAId: (m.team_a_id as string | null) ?? null,
          teamBId: (m.team_b_id as string | null) ?? null,
          feedA: (m.feed_a as unknown) ?? null,
          feedB: (m.feed_b as unknown) ?? null,
          linkedMatchId: (m.linked_match_id as string | null) ?? null,
          actualWinnerId: (m.actual_winner_id as string | null) ?? null,
        }))
        .sort((a, b) => a.sortOrder - b.sortOrder)
      return {
        seasonId: row.season_id as string,
        format: (row.format as string) ?? 'bracket',
        title: (row.title as string) ?? '',
        status: (row.status as string) ?? 'draft',
        lockAt: (row.lock_at as string | null) ?? null,
        seeds: Array.isArray(config.seeds) ? config.seeds : [],
        sisters: config.rolling ? savedSisterPairs(config.rolling) : null,
        matches,
        detectedMatchIds:
          row.format === 'bracket' ? await detectedMatchIds(row.season_id as string) : {},
      }
    })
  )
}

/** Everything only the Pick'em tab shows. */
export async function loadPickemTab() {
  const [pickems, standings, swissSeeds, seasonMatches] = await Promise.all([
    listPickems(),
    pickemStandings(),
    swissTopSeeds(),
    listSeasonMatches(),
  ])
  return { pickems, standings, swissSeeds, seasonMatches }
}

export type PickemTabData = Awaited<ReturnType<typeof loadPickemTab>>

/** Leaderboard imports an admin can pin as a season's final standings. */
async function listLeaderboardBatches() {
  const { data, error: loadError } = await supabaseAdmin
    .from('stat_import_batches')
    .select('id, display_name, source_filename, created_at, metadata')
    .filter('metadata->>import_type', 'eq', 'leaderboard_entries')
    .eq('status', 'applied')
    .order('created_at', { ascending: false })
    .limit(50)
  if (loadError) fail('leaderboard imports', loadError)
  return (data ?? []).map((batch) => ({
    id: batch.id as string,
    label: (batch.metadata?.display_name ??
      batch.display_name ??
      batch.source_filename ??
      new Date(batch.created_at).toLocaleDateString()) as string,
  }))
}

/**
 * Picker options only the Seasons tab shows. The maps and ranked rotation come
 * from outside APIs that can take seconds, so the page never waits for this:
 * the tab fetches it once it is open.
 */
export async function loadSeasonTabOptions() {
  const [leaderboardBatches, maps, rankedRotation] = await Promise.all([
    listLeaderboardBatches(),
    // Empty when valorant-api is down, which the picker shows as "unavailable".
    getValorantMapList(),
    // Null when the lookup is down or its queue is long: the editor then shows no flags.
    fetchCompetitiveMapRotation({ deadline: Date.now() + 2000 }).catch(() => null),
  ])
  return {
    leaderboardBatches,
    valorantMaps: maps.map(({ displayName, listViewIcon }) => ({ displayName, listViewIcon })),
    rankedRotation,
  }
}

export type SeasonTabOptions = Awaited<ReturnType<typeof loadSeasonTabOptions>>

async function countRows(
  what: string,
  query: PromiseLike<{ count: number | null; error: { message?: string } | null }>
): Promise<number> {
  const { count, error: countError } = await query
  if (countError) console.error(`Error counting ${what}:`, countError)
  return count ?? 0
}

/** Badge numbers for tabs whose rows load only when the tab is opened. */
export async function getAdminTabCounts(): Promise<{ users: number; pickems: number }> {
  const head = { count: 'exact', head: true } as const
  const [profiles, unclaimed, pickems] = await Promise.all([
    countRows('profiles', supabaseAdmin.from('profiles').select('id', head)),
    // The Users tab also lists Riot accounts no profile owns.
    countRows(
      'unclaimed players',
      supabaseAdmin
        .from('riot_accounts')
        .select('puuid', head)
        .is('profile_id', null)
        .not('puuid', 'is', null)
    ),
    countRows(
      'pick’ems',
      supabaseAdmin.from('pickem_events').select('id', head).neq('status', 'draft')
    ),
  ])
  return { users: profiles + unclaimed, pickems }
}
