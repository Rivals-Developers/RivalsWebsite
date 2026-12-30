import { combinePickemSeasonTotals, isPickemComplete } from '#lib/pickems.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRows, fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import { createNotification } from '#lib/server/notifications/index.ts'
import {
  getPickemResults,
  getPublishedPickemContextBySeasonId,
  listPickemPublicSubmissions,
} from '#lib/server/pickems.ts'
import { listRollingSubmissions } from '#lib/server/rolling-pickems.ts'
import { loadSeasonThirdPlaceTeamIds } from '#lib/server/seasons/thirdPlace.ts'
import { isShortStint } from '#lib/server/matches/subs.ts'
import { loadIdentityIndex } from '#lib/server/players/identity.ts'
import {
  planAccoladeSync,
  regularMapPlayers,
  seasonContextLabel,
  type AwardDismissal,
  type ExistingAssignment,
  type SeasonAward,
} from '#lib/server/accolades/season-plan.ts'

/**
 * Season accolades assigned from the results a season records, instead of by
 * hand:
 *
 *   1st / 2nd Place  - everyone on `seasons.winner_team_id` / `runner_up_team_id`
 *   3rd Place        - `seasons.third_place_team_id`, else the bracket's 3rd (thirdPlace.ts)
 *   Finals MVP       - `seasons.mvp_profile_id`
 *   Pick'em Champion - the top scorer(s) of the season's finished pick'em
 *
 * A team's players are its roster for that season plus anyone who played a map
 * for at least a quarter of its maps (not one-off subs), less anyone whose only
 * stint on the roster was closed (they left).
 * Each player is matched to a profile through the roster row, their PUUID, or a
 * Riot ID / name that only one profile answers to; anyone who cannot be matched
 * is skipped and picked up by a later sync once their account is linked.
 *
 * Rows the sync writes are `source = 'auto'`. It never touches manual rows, and
 * an automatic row an admin removes is remembered in `accolade_auto_dismissals`.
 */

type AwardKind = 'first' | 'second' | 'third' | 'mvp' | 'pickem'

/** How each award's accolade is found: by preset icon, preferring the seeded name. */
const AWARD_ACCOLADES: Record<AwardKind, { iconKeys: string[]; name: RegExp }> = {
  first: { iconKeys: ['gold_medal'], name: /^1st place$/i },
  second: { iconKeys: ['silver_medal'], name: /^2nd place$/i },
  third: { iconKeys: ['bronze_medal'], name: /^3rd place$/i },
  mvp: { iconKeys: ['mvp_trophy', 'trophy'], name: /\bmvp\b/i },
  pickem: { iconKeys: ['pickem_medal'], name: /pick.?em/i },
}

type AccoladeRow = { id: string; name: string; icon_key: string | null; created_at: string }

type SeasonRow = {
  id: string
  name: string | null
  code: string | null
  winner_team_id: string | null
  runner_up_team_id: string | null
  mvp_profile_id: string | null
}

type RosterSource = { profile_id: string | null; puuid: string | null; player_name: string | null }

export type SeasonAccoladeSyncResult = {
  seasonsChecked: number
  added: SeasonAward[]
  removed: number
  /** Roster or stat names no profile could be matched to, per season. */
  unmatched: Record<string, string[]>
}

function resolveAwardAccolades(accolades: AccoladeRow[]): Partial<Record<AwardKind, string>> {
  const byKind: Partial<Record<AwardKind, string>> = {}
  for (const [kind, rule] of Object.entries(AWARD_ACCOLADES) as Array<
    [AwardKind, (typeof AWARD_ACCOLADES)[AwardKind]]
  >) {
    const candidates = accolades
      .filter((a) => a.icon_key && rule.iconKeys.includes(a.icon_key))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
    const pick = candidates.find((a) => rule.name.test(a.name.trim())) ?? candidates[0]
    if (pick) byKind[kind] = pick.id
  }
  return byKind
}

/**
 * Matches roster and stat rows to profiles: an existing profile link, else the
 * shared identity resolver (PUUID, then a name only one profile answers to).
 */
async function loadProfileResolver() {
  const index = await loadIdentityIndex()
  return (row: RosterSource): string | null =>
    row.profile_id ?? index.resolve(row.player_name, row.puuid)
}

type Resolver = Awaited<ReturnType<typeof loadProfileResolver>>

/** Profiles that played for a team in its season; names left unmatched go to `unmatched`. */
async function loadTeamPlayers(
  teamId: string,
  resolve: Resolver,
  unmatched: Set<string>
): Promise<Set<string>> {
  const [{ data: memberships, error: membershipError }, maps] = await Promise.all([
    supabaseAdmin
      .from('team_memberships')
      .select('profile_id, puuid, player_name, is_active, joined_at, left_at')
      .eq('team_id', teamId),
    fetchAllRowsByKey<RosterSource & { id: number; match_map_id: string }>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select('id, match_map_id, profile_id, puuid, player_name')
        .eq('team_id', teamId)
    ),
  ])
  if (membershipError) throw new Error(`Failed to load roster for team ${teamId}`)

  const onRoster = new Set<string>()
  const leftRoster = new Set<string>()
  for (const m of memberships ?? []) {
    if (isShortStint(m.joined_at, m.left_at)) continue
    const profileId = resolve(m)
    if (!profileId) {
      if (m.player_name) unmatched.add(m.player_name)
      continue
    }
    if (m.is_active && !m.left_at) onRoster.add(profileId)
    else leftRoster.add(profileId)
  }

  const players = new Set(onRoster)
  const offRoster: Array<{ profileId: string; mapId: string }> = []
  const allAppearances: Array<{ profileId: string; mapId: string }> = []
  for (const row of maps) {
    const profileId = resolve(row)
    // Unmatched players still count toward the team's map total.
    allAppearances.push({ profileId: profileId ?? `?${row.player_name}`, mapId: row.match_map_id })
    if (!profileId) {
      if (row.player_name) unmatched.add(row.player_name)
      continue
    }
    // Someone who played and then left the roster did not finish with the team.
    if (onRoster.has(profileId) || leftRoster.has(profileId)) continue
    offRoster.push({ profileId, mapId: row.match_map_id })
  }
  // Off-roster players count only if they were regulars, not one-off subs.
  const regulars = regularMapPlayers(allAppearances)
  for (const { profileId } of offRoster) {
    if (regulars.has(profileId)) players.add(profileId)
  }
  return players
}

/**
 * Top scorer(s) of the season's pick'em total (bracket + weekly matchups
 * combined), once every published pick'em has all its results in.
 */
async function loadPickemChampions(seasonId: string): Promise<string[]> {
  const boards = []
  for (const format of ['bracket', 'matchups'] as const) {
    const ctx = await getPublishedPickemContextBySeasonId(seasonId, format)
    if (!ctx.event || ctx.matches.length === 0) continue
    if (ctx.event.rolling) {
      // Matchups can go unplayed, so an admin says when it is over.
      if (ctx.event.status !== 'scored') return []
      boards.push(await listRollingSubmissions(ctx))
      continue
    }
    const { actualWinners } = await getPickemResults(ctx.event, ctx.matches)
    if (!isPickemComplete(ctx.matches, actualWinners)) return []
    boards.push(await listPickemPublicSubmissions(ctx.event.id, ctx.matches, actualWinners))
  }
  if (boards.length === 0) return []
  return combinePickemSeasonTotals(boards)
    .filter((s) => s.rank === 1 && s.score > 0 && s.user.id)
    .map((s) => s.user.id!)
}

async function computeSeasonAwards(
  season: SeasonRow,
  accoladeFor: Partial<Record<AwardKind, string>>,
  resolve: Resolver
): Promise<{ awards: SeasonAward[]; unmatched: string[] }> {
  const context = seasonContextLabel(season)
  const awards: SeasonAward[] = []
  const unmatched = new Set<string>()
  const award = (kind: AwardKind, profileIds: Iterable<string>) => {
    const accoladeId = accoladeFor[kind]
    if (!accoladeId) return
    for (const profileId of profileIds) {
      awards.push({ accoladeId, profileId, seasonId: season.id, context })
    }
  }

  // The winner is only filled in once a season is over; until then the
  // placements are not settled.
  if (season.winner_team_id) {
    award('first', await loadTeamPlayers(season.winner_team_id, resolve, unmatched))
    if (season.runner_up_team_id) {
      award('second', await loadTeamPlayers(season.runner_up_team_id, resolve, unmatched))
    }
    const placed = new Set([season.winner_team_id, season.runner_up_team_id])
    for (const teamId of await loadSeasonThirdPlaceTeamIds(season.id)) {
      if (placed.has(teamId)) continue
      award('third', await loadTeamPlayers(teamId, resolve, unmatched))
    }
  }

  if (season.mvp_profile_id) award('mvp', [season.mvp_profile_id])

  try {
    award('pickem', await loadPickemChampions(season.id))
  } catch (err) {
    console.error("Failed to resolve pick'em champions for season", season.id, err)
  }

  return { awards, unmatched: [...unmatched].sort() }
}

/**
 * The awards each season's results call for (all seasons, or just `seasonIds`),
 * without comparing them to what is already assigned.
 */
export async function loadSeasonAwards(seasonIdFilter?: string[]): Promise<{
  seasonIds: string[]
  desired: SeasonAward[]
  unmatched: Record<string, string[]>
  accolades: AccoladeRow[]
}> {
  let seasonQuery = supabaseAdmin
    .from('seasons')
    .select('id, name, code, winner_team_id, runner_up_team_id, mvp_profile_id')
  if (seasonIdFilter) seasonQuery = seasonQuery.in('id', seasonIdFilter)

  const [{ data: seasons, error: seasonError }, { data: accolades, error: accoladeError }] =
    await Promise.all([
      seasonQuery,
      supabaseAdmin.from('accolades').select('id, name, icon_key, created_at'),
    ])
  if (seasonError) throw new Error('Failed to load seasons')
  if (accoladeError) throw new Error('Failed to load accolades')

  const seasonRows = (seasons ?? []) as SeasonRow[]
  const accoladeRows = (accolades ?? []) as AccoladeRow[]
  const desired: SeasonAward[] = []
  const unmatched: Record<string, string[]> = {}
  if (seasonRows.length > 0) {
    const accoladeFor = resolveAwardAccolades(accoladeRows)
    const resolve = await loadProfileResolver()
    for (const season of seasonRows) {
      const computed = await computeSeasonAwards(season, accoladeFor, resolve)
      desired.push(...computed.awards)
      if (computed.unmatched.length > 0) unmatched[seasonContextLabel(season)] = computed.unmatched
    }
  }

  return { seasonIds: seasonRows.map((s) => s.id), desired, unmatched, accolades: accoladeRows }
}

/**
 * Bring automatic season accolades in line with season results.
 *
 * `seasonIds` limits the sync to those seasons (default: every season);
 * `profileId` limits it to one player, for after their account is linked.
 * `notify` sends the usual "You earned an accolade" notification for each new
 * award; `dryRun` computes the changes without writing them.
 */
export async function syncSeasonAccolades(
  opts: {
    seasonIds?: string[]
    profileId?: string | null
    notify?: boolean
    dryRun?: boolean
  } = {}
): Promise<SeasonAccoladeSyncResult> {
  const { notify = true, dryRun = false } = opts
  const { seasonIds, desired, unmatched, accolades } = await loadSeasonAwards(opts.seasonIds)
  const result: SeasonAccoladeSyncResult = {
    seasonsChecked: seasonIds.length,
    added: [],
    removed: 0,
    unmatched,
  }
  if (seasonIds.length === 0) return result

  // Every season's labels, so a hand-typed "Season 3" context matches its season.
  const [{ data: allSeasons }, existing, dismissed] = await Promise.all([
    supabaseAdmin.from('seasons').select('id, name, code'),
    fetchAllRows<ExistingAssignment>(() => {
      let q = supabaseAdmin
        .from('accolade_assignments')
        .select('id, accolade_id, profile_id, season_id, context, source')
        .order('id')
      if (opts.profileId) q = q.eq('profile_id', opts.profileId)
      return q
    }),
    fetchAllRows<AwardDismissal>(() =>
      supabaseAdmin
        .from('accolade_auto_dismissals')
        .select('accolade_id, profile_id, season_id')
        .in('season_id', seasonIds)
        .order('created_at')
    ),
  ])

  const plan = planAccoladeSync({
    desired,
    existing,
    dismissed,
    seasons: allSeasons ?? [],
    scope: { seasonIds, profileId: opts.profileId ?? null },
  })
  result.added = plan.insert
  result.removed = plan.remove.length
  if (dryRun) return result

  if (plan.remove.length > 0) {
    const { error: deleteError } = await supabaseAdmin
      .from('accolade_assignments')
      .delete()
      .in(
        'id',
        plan.remove.map((r) => r.id)
      )
    if (deleteError) throw new Error('Failed to remove outdated season accolades')
  }

  if (plan.insert.length > 0) {
    const { error: insertError } = await supabaseAdmin.from('accolade_assignments').insert(
      plan.insert.map((a) => ({
        accolade_id: a.accoladeId,
        profile_id: a.profileId,
        season_id: a.seasonId,
        context: a.context,
        source: 'auto',
      }))
    )
    if (insertError) throw new Error('Failed to add season accolades')

    if (notify) {
      const names = new Map(((accolades ?? []) as AccoladeRow[]).map((a) => [a.id, a.name]))
      // Each links to its own player, so they can't share one `notifyMany`.
      await Promise.all(
        plan.insert.map((a) => {
          const name = names.get(a.accoladeId)
          return createNotification({
            recipientProfileId: a.profileId,
            type: 'accolade_awarded',
            title: name ? `You earned an accolade: ${name}` : 'You earned an accolade',
            body: a.context,
            link: `/players/${a.profileId}`,
            entityType: 'accolade',
            entityId: a.accoladeId,
          })
        })
      )
    }
  }

  return result
}

/**
 * `syncSeasonAccolades` for call sites where awarding accolades is a side
 * effect: a failure is logged, never thrown, so it cannot fail the save that
 * triggered it.
 */
export async function syncSeasonAccoladesSafely(
  opts: Parameters<typeof syncSeasonAccolades>[0]
): Promise<void> {
  try {
    await syncSeasonAccolades(opts)
  } catch (err) {
    console.error('Season accolade sync failed:', err)
  }
}
