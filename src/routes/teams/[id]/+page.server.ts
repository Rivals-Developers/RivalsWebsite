import { membershipRoles } from '#lib/teams/roles.ts'
import { error } from '@sveltejs/kit'
import { cardVersion, joinDescription, type PageMeta } from '#lib/meta.ts'
import { isComputedBatch, pickStandingsBatch } from '#lib/server/leaderboard/batch.ts'
import { loadTeamRankHistory } from '#lib/server/leaderboard/history.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { cacheForNonAdmins, publicDataCache } from '#lib/server/cache.ts'
import { loadContinuesOptions, loadTeamHistory } from '#lib/server/teams/history.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { isQueuedMatch, loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { loadSeasonTeams } from '#lib/server/teams/season-teams.ts'
import { loadTeamPlayoffResult } from '#lib/server/seasons/finalPlacements.ts'
import { getSeasonSeeds } from '#lib/server/seasons/seeds.ts'
import { topAgents } from '#lib/server/matches/preview.ts'
import { isShortStint } from '#lib/server/matches/subs.ts'
import { riotNamesByProfile } from '#lib/server/players/directory.ts'
import { getValorantMapLookup, mapThumbFor } from '#lib/server/valorant/maps.ts'
import { teamVetoStats, type VetoStatsMap, type VetoStatsMatch } from '#lib/matches/vetoStats.ts'
import { loadMatchOdds } from '#lib/server/predictions.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import {
  aggregateRoster,
  resolveSeasonStatBatchIds,
  type SeasonStatRow,
} from '#lib/server/stats/season-batches.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

type ProfileRow = {
  id: string
  display_name?: string | null
  discord_id?: string | null
  avatar_url?: string | null
}

type MembershipRow = {
  id: number
  profile_id?: string | null
  player_name?: string | null
  role?: string | null
  joined_at?: string | null
  left_at?: string | null
  is_active?: boolean | null
  metadata?: { hidden_from_history?: boolean } | null
}

type LoadInput = { params: { id: string }; locals: App.Locals }

export const load = async (input: LoadInput) => {
  const [page, odds] = await Promise.all([
    cacheForNonAdmins(input.locals.user, `team:${input.params.id}`, () => loadTeam(input)),
    loadMatchOdds(),
  ])
  return { ...page, odds }
}

async function loadTeam({ params, locals }: LoadInput) {
  const teamId = params.id
  if (!UUID_RE.test(teamId)) throw error(404, 'Team not found')

  const viewerRole = locals.user?.role ?? null
  const isAdmin = viewerRole === 'admin'

  const queued = await loadQueuedTeams()
  const { data: team, error: teamError } = await supabaseAdmin
    .from('teams')
    .select(
      'id, name, tag, logo_path, approval_status, status, metadata, created_at, season_id, season:seasons!teams_season_id_fkey (id, name, code, metadata)'
    )
    .eq('id', teamId)
    .maybeSingle()

  if (teamError || !team) throw error(404, 'Team not found')
  if (!isAdmin && (team.approval_status !== 'approved' || queued.has(teamId))) {
    throw error(404, 'Team not found')
  }

  const teamSeasonIdRaw = (team as { season_id?: string | null }).season_id ?? null
  type SeasonRel = {
    id: string
    name?: string | null
    code?: string | null
    metadata?: { stat_batches?: unknown } | null
  }
  const teamSeason =
    [(team as { season?: SeasonRel | SeasonRel[] | null }).season].flat()[0] ?? null
  const teamSeasonName = teamSeason?.name ?? null

  /*
   * Everything below depends only on the team, so it goes out in one round
   * trip rather than six. The loader used to await thirteen queries in series;
   * the remaining `await`s are genuine dependency waits.
   */
  const [
    { data: membershipRows, error: membershipError },
    { data: completedMatches },
    { data: scheduledMatches },
    { data: leaderboardBatches },
    { data: activeSeason },
    teamSeeds,
    { data: vetoRuns },
    history,
    continuesOptions,
    seasonTeams,
    playoffResult,
  ] = await Promise.all([
    supabaseAdmin
      .from('team_memberships')
      .select('id, profile_id, player_name, role, joined_at, left_at, is_active, metadata')
      .eq('team_id', teamId)
      // Closed stints too: they are the players who left this team mid-event.
      .or('is_active.eq.true,left_at.not.is.null')
      .order('left_at', { ascending: false, nullsFirst: true }),
    // One query serves both the match history list (top 20) and every completed
    // match id for the Maps card.
    supabaseAdmin
      .from('matches')
      .select(
        `
      id,
      status,
      approval_status,
      scheduled_at,
      ended_at,
      team_a_id,
      team_b_id,
      team_a_score,
      team_b_score,
      winner_team_id,
      team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
      team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path)
    `
      )
      .eq('status', 'completed')
      .eq('approval_status', 'approved')
      .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`)
      .order('scheduled_at', { ascending: false }),
    supabaseAdmin
      .from('matches')
      .select(
        `
      id,
      status,
      approval_status,
      scheduled_at,
      team_a_id,
      team_b_id,
      team_a_score,
      team_b_score,
      team_a:teams!matches_team_a_id_fkey (id, name, tag, logo_path),
      team_b:teams!matches_team_b_id_fkey (id, name, tag, logo_path)
    `
      )
      .in('status', ['scheduled', 'live'])
      .eq('approval_status', 'approved')
      .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`)
      .order('scheduled_at', { ascending: true })
      .limit(10),
    supabaseAdmin
      .from('stat_import_batches')
      .select('id, season_id, display_name, created_at, metadata')
      .filter('metadata->>import_type', 'eq', 'leaderboard_entries')
      .eq('status', 'applied')
      .order('created_at', { ascending: false })
      .limit(50),
    supabaseAdmin
      .from('seasons')
      .select('id, name, code, metadata')
      .eq('is_active', true)
      .maybeSingle(),
    // Seed comes from the bracket of the season this team belongs to.
    getSeasonSeeds(teamSeasonIdRaw),
    // Every site veto, kept apart so a database without the veto columns still
    // shows the records.
    supabaseAdmin
      .from('matches')
      .select('team_a_id, team_b_id, veto_run')
      .eq('approval_status', 'approved')
      .neq('status', 'cancelled')
      .not('veto_run', 'is', null)
      .or(`team_a_id.eq.${teamId},team_b_id.eq.${teamId}`),
    // An extra on this page: it still opens if the history can't be read.
    loadTeamHistory(teamId, isAdmin).catch((err) => {
      console.error('Error loading team history:', err)
      return null
    }),
    isAdmin
      ? loadContinuesOptions(teamId, teamSeasonIdRaw).catch((err) => {
          console.error('Error loading teams to link:', err)
          return []
        })
      : [],
    loadSeasonTeams(teamSeasonIdRaw, teamId),
    // Without it the page still shows the regular-season rank.
    teamSeasonIdRaw
      ? loadTeamPlayoffResult(teamSeasonIdRaw, teamId).catch((err) => {
          console.error('Error loading playoff result:', err)
          return null
        })
      : null,
  ])

  if (membershipError) throw error(500, 'Failed to load team roster')

  const matchHistory = (completedMatches ?? []).slice(0, 20)
  const upcomingMatches = (scheduledMatches ?? []).filter(
    (m) => isAdmin || !isQueuedMatch(m, queued)
  )

  // The team's season's calculated standings when it has them; otherwise the
  // newest import, as before.
  const batchList = leaderboardBatches ?? []
  const leaderboardBatch =
    pickStandingsBatch(batchList.filter((b) => b.season_id === teamSeasonIdRaw)) ??
    batchList[0] ??
    null

  const profileIds = Array.from(
    new Set(
      (membershipRows ?? []).map((m) => m.profile_id).filter((id): id is string => Boolean(id))
    )
  )

  // Roster numbers cover the season the team played in, so a past team keeps the
  // stats its players had then. Only a team without a season uses the active one.
  const statsSeason: SeasonRel | null = teamSeason ?? activeSeason ?? null
  const statsSeasonId = statsSeason?.id ?? null

  // Week-by-week rank, replayed from matches. Only for calculated standings of
  // the team's own season: a CSV table has no matches behind it to replay.
  const rankHistorySeasonId =
    leaderboardBatch &&
    isComputedBatch(leaderboardBatch) &&
    leaderboardBatch.season_id === teamSeasonIdRaw
      ? teamSeasonIdRaw
      : null

  const completedTeamA = new Map(
    ((completedMatches ?? []) as Array<{ id: string; team_a_id: string }>).map((m) => [
      m.id,
      m.team_a_id,
    ])
  )

  const [
    { data: profileRows },
    { data: leaderboardEntry },
    rankHistory,
    { data: playedMapRows },
    riotNames,
    agentByProfile,
  ] = await Promise.all([
    profileIds.length > 0
      ? supabaseAdmin
          .from('profiles')
          .select('id, display_name, discord_id, avatar_url')
          .in('id', profileIds)
      : Promise.resolve({ data: [] as ProfileRow[] }),
    leaderboardBatch
      ? supabaseAdmin
          .from('leaderboard_entries')
          .select('rank, points, matches_played, wins, losses, map_wins, map_losses, round_diff')
          .eq('import_batch_id', leaderboardBatch.id)
          .eq('team_id', teamId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    rankHistorySeasonId
      ? loadTeamRankHistory(rankHistorySeasonId, teamId).catch(() => [])
      : Promise.resolve([]),
    completedTeamA.size > 0
      ? supabaseAdmin
          .from('match_maps')
          .select('match_id, map_name, team_a_rounds, team_b_rounds, is_voided')
          .in('match_id', [...completedTeamA.keys()])
      : Promise.resolve({ data: [] }),
    riotNamesByProfile(profileIds),
    loadMainAgents(teamId, profileIds),
  ])

  const vetoStats = teamVetoStats(
    teamId,
    (vetoRuns ?? []) as VetoStatsMatch[],
    (
      (playedMapRows ?? []) as Array<
        Omit<VetoStatsMap, 'team_a_id'> & { match_id: string; is_voided: boolean | null }
      >
    )
      .filter((m) => !m.is_voided)
      .map((m) => ({ ...m, team_a_id: completedTeamA.get(m.match_id) ?? '' }))
  )

  // List-view art behind each Maps row, keyed by lowercased map name. The
  // lookup is cached server-wide; a failed fetch leaves the rows plain.
  const mapArt: Record<string, string> = {}
  if (vetoStats.maps.length > 0) {
    const mapLookup = await getValorantMapLookup()
    for (const m of vetoStats.maps) {
      const url = mapThumbFor(mapLookup, m.map)
      if (url) mapArt[m.map.toLowerCase()] = url
    }
  }

  const profileById = new Map<string, ProfileRow>()
  for (const p of profileRows ?? []) profileById.set(p.id, p)

  const toPlayer = (m: MembershipRow) => {
    const p = profileById.get(m.profile_id ?? '')
    return {
      profile_id: m.profile_id,
      player_name: m.player_name ?? null,
      role: m.role ?? 'player',
      roles: membershipRoles(m),
      display_name: p?.display_name ?? null,
      // Same rule as the player page: only a linked Discord account's picture.
      avatar_url: p?.discord_id ? (p.avatar_url ?? null) : null,
    }
  }

  const memberships = (membershipRows ?? []) as MembershipRow[]
  const openMemberships = memberships.filter((m) => m.is_active && !m.left_at)
  const roster = openMemberships.map(toPlayer)

  // Players who left this team: one row each, at their latest departure. A
  // closed row for someone still on the roster is a retired duplicate slot,
  // and one closed within a day of opening is a mis-entry; neither is a departure.
  // An admin can also hide an entry (a player entered twice under another name);
  // `membership_ids` carries every closed stint folded into the row so hiding
  // it hides them all, and hidden entries still reach admins to be restored.
  const memberKey = (m: MembershipRow) =>
    m.profile_id ? `p:${m.profile_id}` : `n:${(m.player_name ?? '').trim().toLowerCase()}`
  const onRoster = new Set(openMemberships.map(memberKey))
  type FormerPlayer = ReturnType<typeof toPlayer> & {
    joined_at: string | null
    left_at: string
    membership_ids: number[]
    hidden: boolean
  }
  const formerByKey = new Map<string, FormerPlayer>()
  for (const m of memberships) {
    const key = memberKey(m)
    if (!m.left_at || isShortStint(m.joined_at, m.left_at) || onRoster.has(key)) continue
    const existing = formerByKey.get(key)
    if (existing) {
      existing.membership_ids.push(m.id)
      existing.hidden &&= Boolean(m.metadata?.hidden_from_history)
      continue
    }
    formerByKey.set(key, {
      ...toPlayer(m),
      joined_at: m.joined_at ?? null,
      left_at: m.left_at,
      membership_ids: [m.id],
      hidden: Boolean(m.metadata?.hidden_from_history),
    })
  }
  const formerPlayers = [...formerByKey.values()].filter((p) => isAdmin || !p.hidden)

  // Every event of that season — for Season 4 that is Kickoff, the regular
  // season, play-ins and playoffs — summed into one line per player. The curated
  // list (or a season's `metadata.stat_batches` override) wins when present.
  let seasonBatchIds = resolveSeasonStatBatchIds(statsSeason)

  // A season with no curated list (a newer one run off auto-generated match
  // batches, say) falls back to every generated stats batch scoped to *this*
  // season. Generated batches carry a real `season_id`; CSV imports leave it
  // NULL, so this stays inside that season instead of borrowing another
  // season's numbers the way the old coverage-based fallback did.
  if (seasonBatchIds.length === 0 && statsSeasonId) {
    const { data: seasonBatches } = await supabaseAdmin
      .from('stat_import_batches')
      .select('id')
      .filter('metadata->>import_type', 'eq', 'rivals_group_stats')
      .eq('season_id', statsSeasonId)
      .eq('status', 'applied')
      .gt('row_count', 0)

    seasonBatchIds = ((seasonBatches ?? []) as Array<{ id: string }>).map((b) => b.id)
  }

  const { seasonStatRows, statsSources } =
    seasonBatchIds.length > 0
      ? ((await publicDataCache.wrap(`team-season-stats:${seasonBatchIds.join(',')}`, async () => {
          const [{ data: statRows }, { data: batchRows }] = await Promise.all([
            supabaseAdmin
              .from('rivals_group_stats')
              .select('profile_id, player_name, acs, kd, adr, games, rounds, kills, deaths')
              .in('import_batch_id', seasonBatchIds),
            supabaseAdmin
              .from('stat_import_batches')
              .select('id, display_name, sort_order')
              // `sort_order` counts down from the newest import, so descending
              // lists the events in the order they were played.
              .in('id', seasonBatchIds)
              .order('sort_order', { ascending: false, nullsFirst: false }),
          ])
          return {
            seasonStatRows: (statRows ?? []) as SeasonStatRow[],
            statsSources: (batchRows ?? [])
              .map((batch) => batch.display_name)
              .filter((name): name is string => Boolean(name)),
          }
        })) as { seasonStatRows: SeasonStatRow[]; statsSources: string[] })
      : { seasonStatRows: [] as SeasonStatRow[], statsSources: [] as string[] }

  // Match rows to the roster by profile, then by any alias the player is known
  // by — most pre-claim imports have a NULL profile_id.
  const rosterStats = aggregateRoster(
    roster.map((player) => ({
      profile_id: player.profile_id,
      names: [player.player_name, ...(riotNames.get(player.profile_id ?? '') ?? [])],
    })),
    seasonStatRows
  )

  type MatchTeamRel = { id: string; name: string; tag: string | null; logo_path?: string | null }

  /** Flatten the embedded team rows and resolve their logo URLs. */
  const withTeamLogos = <T extends { team_a?: unknown; team_b?: unknown }>(rows: T[]) =>
    rows.map((row) => {
      const side = (value: unknown) => {
        const rel = (Array.isArray(value) ? value[0] : value) as MatchTeamRel | null | undefined
        return rel ? { ...rel, logo_url: getTeamLogoUrl(rel) } : null
      }
      return { ...row, team_a: side(row.team_a), team_b: side(row.team_b) }
    })

  // Link preview: season, record and who is on the team.
  const played = matchHistory ?? []
  const wins = played.filter((m) => m.winner_team_id === team.id).length
  const losses = played.filter((m) => m.winner_team_id && m.winner_team_id !== team.id).length
  const rosterNames = roster
    .map((p) => p.display_name ?? p.player_name)
    .filter((n): n is string => !!n)
  // The team's own season (embedded on the team row), falling back to the active one.
  const metaSeason = teamSeasonName ?? statsSeason?.name ?? null
  const meta: PageMeta = {
    title: team.tag ? `${team.name} [${team.tag}]` : team.name,
    description: joinDescription([
      metaSeason,
      wins + losses > 0 ? `${wins}–${losses} in series` : null,
      rosterNames.length ? `Roster: ${rosterNames.join(', ')}` : null,
    ]),
    // The generated card (/og/team/[id].png). The `v` changes with what it
    // shows, so Discord fetches a fresh image.
    image: `/og/team/${team.id}.png?v=${cardVersion([
      team.name,
      team.tag,
      team.logo_path,
      metaSeason,
      wins,
      losses,
      rosterNames,
      playoffResult?.label,
    ])}`,
    largeImage: true,
  }

  return {
    meta,
    team: {
      id: team.id,
      name: team.name,
      tag: team.tag ?? null,
      logo_url: getTeamLogoUrl(team),
      status: team.status,
      org: team.metadata?.org ?? null,
      about: team.metadata?.about ?? null,
      created_at: team.created_at,
    },
    /** The event this team plays in, and its teams, to get back to or switch between them. */
    event: teamSeason?.code
      ? { code: teamSeason.code, name: teamSeason.name ?? teamSeason.code }
      : null,
    seasonTeams,
    seed: teamSeeds[team.id] ?? null,
    roster: roster.map((player, index) => ({
      ...player,
      stats: rosterStats[index],
      agent: agentByProfile.get(player.profile_id ?? '') ?? null,
    })),
    formerPlayers,
    history,
    continuesOptions,
    seeds: teamSeeds,
    matchHistory: withTeamLogos(matchHistory ?? []),
    upcomingMatches: withTeamLogos(upcomingMatches),
    /** The season the roster numbers cover, so the page can say so. */
    statsSeasonName: statsSeason?.name ?? null,
    /** Every event folded into those numbers, for the card's tooltip. */
    statsSources,
    leaderboard: leaderboardEntry
      ? {
          ...leaderboardEntry,
          batch: {
            display_name: leaderboardBatch?.display_name ?? null,
            as_of_date: leaderboardBatch?.metadata?.as_of_date ?? null,
          },
        }
      : null,
    /** Playoff place, beside the regular-season rank. Null for a team not in the bracket. */
    playoffResult,
    rankHistory,
    vetoStats,
    mapArt,
    viewer: { isAdmin },
  }
}

/** Each player's most played agent on this team, or anywhere if they haven't played for it. */
async function loadMainAgents(teamId: string, profileIds: string[]): Promise<Map<string, string>> {
  if (profileIds.length === 0) return new Map()
  try {
    const rows = await fetchAllRowsByKey<{
      id: number
      team_id: string | null
      profile_id: string | null
      agents: string | null
    }>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select('id, team_id, profile_id, agents')
        .in('profile_id', profileIds)
    )
    const main = [...topAgents(rows), ...topAgents(rows.filter((r) => r.team_id === teamId))]
    return new Map(main.flatMap(([id, agents]) => (agents[0] ? [[id, agents[0]] as const] : [])))
  } catch (err) {
    // The cards still work without the agent.
    console.error('Error loading player agents:', err)
    return new Map()
  }
}
