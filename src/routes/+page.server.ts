import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import type { MatchStreamRow } from '#lib/server/db-rows.ts'
import { isUnreachableError } from '#lib/server/supabase/unreachable.ts'
import { getSeasonStandingsRanks } from '#lib/server/leaderboard/ranks.ts'
import { loadPublishedArticles } from '#lib/server/articles/index.ts'
import { loadSignupSeason } from '#lib/server/signups/season.ts'
import { getSeasonLogoUrl } from '#lib/server/seasons/logo.ts'
import { resolveSeasonSchedule } from '#lib/seasons/schedule.ts'
import { currentMap } from '#lib/matches/current-map.ts'
import type { VetoRun } from '#lib/matches/veto.ts'
import { loadMatchOdds } from '#lib/server/predictions.ts'
import { pickedMaps } from '#lib/server/matches/picked-maps.ts'

const MATCH_COLUMNS = `
  id,
  season_id,
  status,
  best_of,
  scheduled_at,
  team_a_score,
  team_b_score,
  designation:metadata->>designation,
  veto_run,
  map_vetoes:metadata->map_vetoes,
  match_maps (map_order, map_name, is_voided),
  team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
  team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path)
`

const HOME_CACHE_KEY = 'home'

/** How many articles the home sidebar lists; more scroll inside it. */
const SIDEBAR_ARTICLES = 8

/** How many upcoming matches the "Up next" strip shows. */
const UPCOMING_LIMIT = 5
/** One more than the home page lists, since the newest can be in the hero. */
const RECENT_RESULTS_LIMIT = 6

/** How many teams the home standings show. */
const STANDINGS_LIMIT = 5

type TeamRef = { id: string; name: string; tag: string | null; logo_path: string | null }

function withLogo(value: TeamRef | TeamRef[] | null) {
  const team = Array.isArray(value) ? value[0] : value
  return team ? { ...team, logo_url: getTeamLogoUrl(team) } : null
}

type RawMatch = {
  id: string
  status: string
  best_of: number
  scheduled_at: string | null
  team_a_score: number | null
  team_b_score: number | null
  designation: string | null
  team_a: unknown
  team_b: unknown
  veto_run: VetoRun | null
  /** The veto log a captain or the Discord bot saved, when there was no veto on the site. */
  map_vetoes: string[] | null
  match_maps: Array<{ map_order: number; map_name: string | null; is_voided: boolean | null }>
}

function normalizeMatch(raw: RawMatch) {
  const { veto_run: _run, map_vetoes: _log, match_maps: maps, ...match } = raw
  const played = maps
    .filter((map) => !map.is_voided)
    .sort((a, b) => a.map_order - b.map_order)
    .flatMap((map) => map.map_name ?? [])
  return {
    ...match,
    map: currentMap({
      completed: match.status === 'completed',
      picks: match.status === 'completed' ? [] : pickedMaps(raw),
      played,
    }),
    designation: match.designation ?? null,
    team_a: withLogo(match.team_a as TeamRef | TeamRef[] | null),
    team_b: withLogo(match.team_b as TeamRef | TeamRef[] | null),
  }
}

/**
 * The landing page: one hero chosen from the season's state, plus short
 * a preview of the schedule. The full feed lives at /matches.
 */
export const load = async ({ locals }: { locals: App.Locals }) => {
  const [home, odds] = await Promise.all([
    publicDataCache.wrap(
      HOME_CACHE_KEY,
      loadHome,
      // An outage must not stick around after the database is back.
      (home) => !(home as Home).unreachable
    ) as Promise<Home>,
    loadMatchOdds(),
  ])
  if (home.unreachable) locals.skipEdgeCache = true
  return { ...home, odds }
}

type Home = Awaited<ReturnType<typeof loadHome>>

async function loadHome() {
  const [
    { data: season, error: seasonError },
    signupSeason,
    { data: externalSeasons },
    latestArticles,
    queued,
  ] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select('id, code, name, kind, starts_on, ends_on, metadata, logo_path')
      .eq('is_active', true)
      .maybeSingle(),
    loadSignupSeason(),
    supabaseAdmin.from('seasons').select('id').eq('kind', 'external'),
    loadPublishedArticles(SIDEBAR_ARTICLES),
    loadQueuedTeams(),
  ])
  const queuedIds = queued.size > 0 ? `(${[...queued.keys()].join(',')})` : null
  const externalSeasonIds = (externalSeasons ?? []).map((s) => s.id as string)

  if (seasonError) console.error('Failed to load active season:', seasonError)
  const unreachable = isUnreachableError(seasonError)

  const seasonId = season?.id ?? null

  // A season other than the active one taking signups is the upcoming
  // tournament, and the hero is about it — so it needs its own logo and dates.
  const upcomingSignupQuery =
    signupSeason && signupSeason.id !== seasonId
      ? supabaseAdmin
          .from('seasons')
          .select('id, code, name, starts_on, logo_path')
          .eq('id', signupSeason.id)
          .maybeSingle()
      : Promise.resolve({ data: null })

  // Unfinished matches, soonest first. The client decides which are live, same as
  // the /matches feed. Ones left without a result for a day must not use up the limit.
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString()
  const openQuery = (excludeExternal: boolean) => {
    let q = supabaseAdmin
      .from('matches')
      .select(MATCH_COLUMNS)
      .eq('approval_status', 'approved')
      .not('status', 'in', '(completed,cancelled)')
      .or(`status.eq.live,scheduled_at.is.null,scheduled_at.gte.${dayAgo}`)
      .order('scheduled_at', { ascending: true, nullsFirst: false })
      .limit(UPCOMING_LIMIT + 5)
    if (queuedIds) q = q.not('team_a_id', 'in', queuedIds).not('team_b_id', 'in', queuedIds)
    if (seasonId) q = q.eq('season_id', seasonId)
    else if (excludeExternal) q = q.not('season_id', 'in', `(${externalSeasonIds.join(',')})`)
    return q
  }
  const recentQuery = (excludeExternal: boolean) => {
    let q = supabaseAdmin
      .from('matches')
      .select(MATCH_COLUMNS)
      .eq('approval_status', 'approved')
      .eq('status', 'completed')
      .order('scheduled_at', { ascending: false, nullsFirst: false })
      .limit(RECENT_RESULTS_LIMIT)
    if (seasonId) q = q.eq('season_id', seasonId)
    else if (excludeExternal) q = q.not('season_id', 'in', `(${externalSeasonIds.join(',')})`)
    return q
  }

  const playersQuery = (season: string) => {
    const q = supabaseAdmin
      .from('team_memberships')
      .select('id', { count: 'exact', head: true })
      .eq('season_id', season)
      .eq('is_active', true)
    return queuedIds ? q.not('team_id', 'in', queuedIds) : q
  }

  // With no active season the feed spans every season, and external events
  // (Shitter League) are hidden by default on the client. The data is shared
  // between visitors, so send both the filtered and the full lists and let
  // the browser pick by the visitor's toggle.
  const splitExternal = !seasonId && externalSeasonIds.length > 0
  const emptyMatches = Promise.resolve({ data: null as RawMatch[] | null, error: null })
  const [
    { data: upcomingSignup },
    openAllRes,
    recentAllRes,
    openRes,
    recentRes,
    teamsRes,
    playedRes,
    playersRes,
    ranks,
  ] = await Promise.all([
    upcomingSignupQuery,
    splitExternal ? openQuery(false) : emptyMatches,
    splitExternal ? recentQuery(false) : emptyMatches,
    openQuery(true),
    recentQuery(true),
    seasonId
      ? supabaseAdmin
          .from('teams')
          .select('id, name, tag, logo_path')
          .eq('season_id', seasonId)
          .eq('approval_status', 'approved')
      : Promise.resolve({ data: [] as TeamRef[], error: null }),
    seasonId
      ? supabaseAdmin
          .from('matches')
          .select('id', { count: 'exact', head: true })
          .eq('season_id', seasonId)
          .eq('approval_status', 'approved')
          .eq('status', 'completed')
      : Promise.resolve({ count: 0, error: null }),
    seasonId ? playersQuery(seasonId) : Promise.resolve({ count: 0, error: null }),
    seasonId ? getSeasonStandingsRanks(seasonId) : Promise.resolve({} as Record<string, number>),
  ])

  if (openRes.error) console.error('Failed to load upcoming matches:', openRes.error)
  if (recentRes.error) console.error('Failed to load recent results:', recentRes.error)

  const normalizeAll = (rows: RawMatch[] | null) => (rows ?? []).map(normalizeMatch)
  const upcoming = normalizeAll(openRes.data as RawMatch[] | null)
  const recentResults = normalizeAll(recentRes.data as RawMatch[] | null)
  const upcomingAll = splitExternal ? normalizeAll(openAllRes.data as RawMatch[] | null) : null
  const recentResultsAll = splitExternal
    ? normalizeAll(recentAllRes.data as RawMatch[] | null)
    : null

  // Streams only matter for a match that might be live right now.
  const liveCandidateIds = [...upcoming, ...(upcomingAll ?? [])]
    .filter(
      (m) => m.status === 'live' || (m.scheduled_at && Date.parse(m.scheduled_at) <= Date.now())
    )
    .map((m) => m.id)
    .filter((id, i, ids) => ids.indexOf(id) === i)
  const streamsByMatch: Record<string, MatchStreamRow[]> = {}
  if (liveCandidateIds.length > 0) {
    const { data: streams } = await supabaseAdmin
      .from('match_streams')
      .select('id, match_id, platform, stream_url, is_primary, status, metadata')
      .in('match_id', liveCandidateIds)
      .order('is_primary', { ascending: false })
    for (const stream of (streams ?? []) as MatchStreamRow[]) {
      ;(streamsByMatch[stream.match_id] ??= []).push(stream)
    }
  }

  const teams = ((teamsRes.data ?? []) as TeamRef[])
    .filter((t) => !queued.has(t.id))
    .map((t) => ({ ...t, logo_url: getTeamLogoUrl(t) }))

  return {
    season: season
      ? {
          id: season.id,
          code: season.code,
          name: season.name,
          startsOn: season.starts_on as string | null,
          endsOn: season.ends_on as string | null,
          logoUrl: getSeasonLogoUrl(season),
          schedule: resolveSeasonSchedule(season.metadata as Record<string, unknown> | null),
        }
      : null,
    // A separately flagged signup season (the next one) gets the hero; the
    // active season's own always-open signups are only a secondary button.
    upcomingSignup: upcomingSignup
      ? {
          id: upcomingSignup.id,
          code: upcomingSignup.code,
          name: upcomingSignup.name,
          startsOn: upcomingSignup.starts_on as string | null,
          logoUrl: getSeasonLogoUrl(upcomingSignup),
        }
      : null,
    upcoming: upcoming.map((m) => ({ ...m, streams: streamsByMatch[m.id] ?? [] })),
    recentResults,
    /** Same lists including external events; null when they'd be identical. */
    upcomingAll: upcomingAll?.map((m) => ({ ...m, streams: streamsByMatch[m.id] ?? [] })) ?? null,
    recentResultsAll,
    seeds: ranks,
    standings: teams
      .filter((t) => ranks[t.id] != null)
      .map((t) => ({ id: t.id, name: t.name, logo_url: t.logo_url, rank: ranks[t.id] }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, STANDINGS_LIMIT),
    stats: {
      teams: teams.length,
      players: playersRes.count ?? 0,
      matchesPlayed: playedRes.count ?? 0,
    },
    latestArticles,
    unreachable,
  }
}
