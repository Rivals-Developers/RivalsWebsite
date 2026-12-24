import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRows } from '#lib/server/supabase/fetch-all.ts'
import { resolveSeasonStatBatchIds } from '#lib/server/stats/season-batches.ts'
import { loadSignupSeason, type SignupSeason } from '#lib/server/signups/season.ts'
import {
  clearPerformanceCache,
  loadPerformanceForPlayers,
  loadPerformanceSeasons,
} from '#lib/server/signups/performance.ts'
import { rescoreSeasonSignups } from '#lib/server/signups/rescore.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { compareNames, escapeLike, statNameBase } from './stat-alias-match'

/**
 * Stat aliases: past-season stat lines recorded under a name that is not tied
 * to any player, matched to the signup season's players for an admin to
 * approve.
 *
 * Season 1-4 stats came from spreadsheets keyed by in-game name only, so a
 * player who has since renamed ("Andwier" → "Ninjas Low Taper") gets no
 * league-performance bonus until those lines carry their profile id. Each
 * suggestion is worked out fresh when the review page loads; decisions are kept
 * in the admin audit log (`admin_actions`), which also stops a rejected
 * suggestion from coming back.
 */

export const STAT_ALIAS_ACTIONS = {
  linked: 'stat_alias_linked',
  rejected: 'stat_alias_rejected',
  undone: 'stat_alias_undone',
} as const

export class StatAliasError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

export type AliasSeasonLine = {
  code: string
  name: string
  rounds: number
  rank: string | null
  countsForBonus: boolean
}

export type UnlinkedStatName = {
  base: string
  /** Every spelling seen under this base, most-played first. */
  names: string[]
  seasons: AliasSeasonLine[]
  rowCount: number
}

export type AliasSuggestion = UnlinkedStatName & {
  profileId: string
  player: string
  hasBonus: boolean
  confidence: 'strong' | 'possible'
  reasons: string[]
  warnings: string[]
}

export type AliasPlayer = {
  profileId: string
  label: string
  hasBonus: boolean
  knownNames: string[]
}

export type AliasDecision = {
  id: number
  kind: 'linked' | 'rejected'
  base: string
  names: string[]
  profileId: string
  player: string
  rowsLinked: number
  at: string
  undone: boolean
}

export type AliasReview = {
  season: SignupSeason | null
  suggestions: AliasSuggestion[]
  players: AliasPlayer[]
  unlinked: UnlinkedStatName[]
  decisions: AliasDecision[]
}

type StatSeason = {
  id: string
  code: string
  name: string
  batchIds: string[]
  /** The signup season's ratings look back on it. */
  countsForBonus: boolean
}

/** A team-based guess is only offered when the team has this few unexplained names. */
const MAX_TEAM_CANDIDATES = 3

/** Seasons with curated stat batches (S1-S4), oldest first. */
async function loadStatSeasons(signupSeasonId: string | null): Promise<StatSeason[]> {
  const [{ data, error }, performanceSeasons] = await Promise.all([
    supabaseAdmin.from('seasons').select('id, code, name, metadata'),
    loadPerformanceSeasons(signupSeasonId),
  ])
  if (error) throw new Error(`Failed to load seasons: ${error.message}`)
  return (data ?? [])
    .map((s) => ({
      id: s.id as string,
      code: s.code as string,
      name: s.name as string,
      batchIds: resolveSeasonStatBatchIds(s),
      countsForBonus: performanceSeasons.some((p) => p.code === s.code),
    }))
    .filter((s) => s.batchIds.length > 0)
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
}

type StatGroup = {
  base: string
  nameRounds: Map<string, number>
  unlinkedRows: number
  /** Profiles already holding some rows under this base. */
  owners: Set<string>
  seasons: Map<string, { rounds: number; rank: string | null }>
}

/** Every stat line in the curated season batches, grouped by name base. */
async function loadStatGroups(seasons: StatSeason[]): Promise<Map<string, StatGroup>> {
  const seasonByBatch = new Map<string, StatSeason>()
  for (const season of seasons) for (const id of season.batchIds) seasonByBatch.set(id, season)

  type Row = {
    player_name: string | null
    profile_id: string | null
    import_batch_id: string
    rounds: number | null
    league_rank: string | null
  }
  const rows = await fetchAllRows<Row>(() =>
    supabaseAdmin
      .from('rivals_group_stats')
      .select('player_name, profile_id, import_batch_id, rounds, league_rank')
      .in('import_batch_id', [...seasonByBatch.keys()])
      .order('id')
  )

  const groups = new Map<string, StatGroup>()
  for (const row of rows) {
    const base = statNameBase(row.player_name)
    if (!base) continue
    let group = groups.get(base)
    if (!group) {
      group = {
        base,
        nameRounds: new Map(),
        unlinkedRows: 0,
        owners: new Set(),
        seasons: new Map(),
      }
      groups.set(base, group)
    }
    const rounds = Number(row.rounds ?? 0) || 0
    const name = String(row.player_name ?? '').trim()
    group.nameRounds.set(name, (group.nameRounds.get(name) ?? 0) + rounds)
    if (row.profile_id) group.owners.add(row.profile_id)
    else group.unlinkedRows++
    const season = seasonByBatch.get(row.import_batch_id)!
    const line = group.seasons.get(season.code) ?? { rounds: 0, rank: null }
    line.rounds += rounds
    line.rank = row.league_rank || line.rank
    group.seasons.set(season.code, line)
  }
  return groups
}

function describeGroup(group: StatGroup, seasons: StatSeason[]): UnlinkedStatName {
  return {
    base: group.base,
    names: [...group.nameRounds].sort((a, b) => b[1] - a[1]).map(([n]) => n),
    seasons: seasons
      .filter((s) => group.seasons.has(s.code))
      .map((s) => ({
        code: s.code,
        name: s.name,
        rounds: group.seasons.get(s.code)!.rounds,
        rank: group.seasons.get(s.code)!.rank,
        countsForBonus: s.countsForBonus,
      })),
    rowCount: group.unlinkedRows,
  }
}

type DecisionRow = {
  id: number
  action_type: string
  created_at: string
  details: {
    base?: string
    names?: string[]
    profileId?: string
    rowIds?: number[]
    actionId?: number
  } | null
}

async function loadDecisionRows(): Promise<DecisionRow[]> {
  const { data, error } = await supabaseAdmin
    .from('admin_actions')
    .select('id, action_type, created_at, details')
    .in('action_type', Object.values(STAT_ALIAS_ACTIONS))
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(`Failed to load alias decisions: ${error.message}`)
  return (data ?? []) as DecisionRow[]
}

const pairKey = (base: string, profileId: string) => `${base}|${profileId}`

/** Everything the review page shows, for the signup season's players. */
export async function loadAliasReview(): Promise<AliasReview> {
  const season = await loadSignupSeason()
  const [statSeasons, decisionRows] = await Promise.all([
    loadStatSeasons(season?.id ?? null),
    loadDecisionRows(),
  ])
  const groups = await loadStatGroups(statSeasons)

  const unlinked = [...groups.values()]
    .filter((g) => g.unlinkedRows > 0 && g.owners.size === 0)
    .map((g) => describeGroup(g, statSeasons))
    .sort((a, b) => a.base.localeCompare(b.base))

  // Decisions, newest first; an undo marks the action it reversed.
  const undoneIds = new Set(
    decisionRows
      .filter((d) => d.action_type === STAT_ALIAS_ACTIONS.undone)
      .map((d) => Number(d.details?.actionId))
  )
  const rejected = new Set(
    decisionRows
      .filter((d) => d.action_type === STAT_ALIAS_ACTIONS.rejected && !undoneIds.has(d.id))
      .map((d) => pairKey(String(d.details?.base), String(d.details?.profileId)))
  )

  if (!season) {
    return { season, suggestions: [], players: [], unlinked, decisions: [] }
  }

  const { data: signups, error } = await supabaseAdmin
    .from('player_signups')
    .select('profile_id')
    .eq('season_id', season.id)
  if (error) throw new Error(`Failed to load signups: ${error.message}`)
  const profileIds = [...new Set((signups ?? []).map((s) => s.profile_id as string))]

  const decisionProfileIds = decisionRows
    .map((d) => d.details?.profileId)
    .filter((id): id is string => typeof id === 'string')
  const [directory, performance, knownNames, teamEvidence] = await Promise.all([
    loadPlayerDirectory([...new Set([...profileIds, ...decisionProfileIds])]),
    loadPerformanceForPlayers(profileIds),
    loadKnownNames(profileIds),
    loadTeamEvidence(profileIds, statSeasons),
  ])
  const label = (id: string) => {
    const entry = directory.get(id)
    return entry?.riot_name || entry?.display_name || 'Unknown player'
  }

  // Seasons each player already has stats in, under a linked row or their current name.
  const seasonsHeld = new Map<string, Set<string>>()
  for (const group of groups.values()) {
    for (const owner of group.owners) {
      const set = seasonsHeld.get(owner) ?? new Set()
      for (const code of group.seasons.keys()) set.add(code)
      seasonsHeld.set(owner, set)
    }
  }
  // The bonus also finds unlinked lines by current Riot name; those seasons are held too.
  for (const [owner, perf] of performance) {
    const set = seasonsHeld.get(owner) ?? new Set()
    for (const line of perf.seasons) set.add(line.code)
    seasonsHeld.set(owner, set)
  }

  const suggestions: AliasSuggestion[] = []
  const players: AliasPlayer[] = []

  for (const profileId of profileIds) {
    const hasBonus = performance.has(profileId)
    const names = knownNames.get(profileId) ?? []
    players.push({
      profileId,
      label: label(profileId),
      hasBonus,
      knownNames: [...new Set(names.map((n) => n.name))],
    })

    const found = new Map<string, { exact: boolean; reasons: string[] }>()
    const note = (base: string, reason: string, exact: boolean) => {
      const entry = found.get(base) ?? { exact: false, reasons: [] }
      entry.exact ||= exact
      if (!entry.reasons.includes(reason)) entry.reasons.push(reason)
      found.set(base, entry)
    }

    for (const group of groups.values()) {
      if (group.unlinkedRows === 0) continue
      for (const known of names) {
        const match = compareNames(known.name, group.base)
        if (!match) continue
        note(
          group.base,
          `${match === 'exact' ? 'Same name as' : 'Similar to'} their ${known.source} "${known.name}"`,
          match === 'exact'
        )
      }
    }

    // A team-only guess is for a season the player has no stats in: otherwise
    // the unlinked names on their team are just their teammates.
    const held = seasonsHeld.get(profileId)
    for (const team of teamEvidence.get(profileId) ?? []) {
      const open = team.unexplained.filter((b) => groups.get(b)?.unlinkedRows)
      for (const base of open) {
        if (found.has(base)) {
          note(base, `Played for ${team.label} under this name`, true)
        } else if (open.length <= MAX_TEAM_CANDIDATES && !held?.has(team.seasonCode)) {
          const others = team.unclaimedSlots.length
            ? `; roster spots with no player could also be it: ${team.unclaimedSlots.join(', ')}`
            : ''
          // Never 'exact': sharing a team is a lead, not proof.
          note(
            base,
            (open.length === 1
              ? `The only unlinked name in ${team.label} matches, and they were on that team`
              : `One of ${open.length} unlinked names in ${team.label} matches, and they were on that team`) +
              others,
            false
          )
        }
      }
    }

    for (const [base, hit] of found) {
      const group = groups.get(base)!
      if (rejected.has(pairKey(base, profileId))) continue
      const others = [...group.owners].filter((o) => o !== profileId)
      if (others.length > 0) continue // already someone else's name

      const described = describeGroup(group, statSeasons)
      const warnings: string[] = []
      const clash = described.seasons.filter((s) => held?.has(s.code))
      if (clash.length > 0 && !group.owners.has(profileId)) {
        warnings.push(
          `They already have ${clash.map((s) => s.name).join(', ')} stats under another name`
        )
      }
      if (group.owners.has(profileId))
        hit.reasons.push('Some rows under this name are already theirs')
      if (!described.seasons.some((s) => s.countsForBonus)) {
        warnings.push('No rounds in a season the bonus uses')
      }

      suggestions.push({
        ...described,
        profileId,
        player: label(profileId),
        hasBonus,
        confidence: hit.exact && warnings.length === 0 ? 'strong' : 'possible',
        reasons: hit.reasons,
        warnings,
      })
    }
  }

  suggestions.sort(
    (a, b) =>
      Number(a.hasBonus) - Number(b.hasBonus) ||
      Number(a.confidence === 'possible') - Number(b.confidence === 'possible') ||
      a.player.localeCompare(b.player)
  )
  players.sort((a, b) => a.label.localeCompare(b.label))

  const decisions: AliasDecision[] = decisionRows
    .filter((d) => d.action_type !== STAT_ALIAS_ACTIONS.undone)
    .slice(0, 40)
    .map((d) => ({
      id: d.id,
      kind: d.action_type === STAT_ALIAS_ACTIONS.linked ? 'linked' : 'rejected',
      base: String(d.details?.base ?? ''),
      names: d.details?.names ?? [],
      profileId: String(d.details?.profileId ?? ''),
      player: label(String(d.details?.profileId ?? '')),
      rowsLinked: d.details?.rowIds?.length ?? 0,
      at: d.created_at,
      undone: undoneIds.has(d.id),
    }))

  return { season, suggestions, players, unlinked, decisions }
}

type KnownName = { name: string; source: string }

/** Every name a player has gone by on the site: Riot accounts, Discord, signups, rosters. */
async function loadKnownNames(profileIds: string[]): Promise<Map<string, KnownName[]>> {
  const names = new Map<string, KnownName[]>()
  const add = (id: string, name: unknown, source: string) => {
    const value = String(name ?? '').trim()
    if (!value) return
    const list = names.get(id) ?? []
    if (!list.some((n) => n.name.toLowerCase() === value.toLowerCase()))
      list.push({ name: value, source })
    names.set(id, list)
  }

  for (let i = 0; i < profileIds.length; i += 100) {
    const chunk = profileIds.slice(i, i + 100)
    const [accounts, profiles, signups, memberships] = await Promise.all([
      supabaseAdmin.from('riot_accounts').select('profile_id, riot_name').in('profile_id', chunk),
      supabaseAdmin.from('profiles').select('id, display_name, discord_username').in('id', chunk),
      supabaseAdmin
        .from('player_signups')
        .select('profile_id, discord_handle')
        .in('profile_id', chunk),
      supabaseAdmin
        .from('team_memberships')
        .select('profile_id, player_name')
        .in('profile_id', chunk),
    ])
    for (const r of accounts.data ?? []) add(r.profile_id, r.riot_name, 'Riot name')
    for (const r of profiles.data ?? []) {
      add(r.id, r.discord_username, 'Discord name')
      add(r.id, r.display_name, 'display name')
    }
    for (const r of signups.data ?? []) add(r.profile_id, r.discord_handle, 'signup Discord handle')
    for (const r of memberships.data ?? []) add(r.profile_id, r.player_name, 'roster name')
  }
  return names
}

type TeamEvidence = {
  label: string
  seasonCode: string
  unexplained: string[]
  /** Roster spots with no player whose handle matches none of the team's match names: other possible owners. */
  unclaimedSlots: string[]
}

/**
 * For each player, their past-season teams and the unlinked names that played
 * for each team in imported matches without matching anyone on its roster.
 * A renamed player shows up here even when no name of theirs resembles the old
 * one, which is how "Andwier" would have been found.
 */
async function loadTeamEvidence(
  profileIds: string[],
  seasons: StatSeason[]
): Promise<Map<string, TeamEvidence[]>> {
  const seasonById = new Map(seasons.map((s) => [s.id, s]))
  type Membership = {
    profile_id: string | null
    team_id: string
    player_name: string | null
    teams: { name: string; season_id: string } | { name: string; season_id: string }[] | null
  }

  const own: Membership[] = []
  for (let i = 0; i < profileIds.length; i += 100) {
    const { data } = await supabaseAdmin
      .from('team_memberships')
      .select('profile_id, team_id, player_name, teams (name, season_id)')
      .in('profile_id', profileIds.slice(i, i + 100))
    own.push(...((data ?? []) as Membership[]))
  }
  const team = (m: Membership) => (Array.isArray(m.teams) ? m.teams[0] : m.teams)
  const pastTeams = own.filter((m) => {
    const t = team(m)
    return t && seasonById.has(t.season_id)
  })
  const teamIds = [...new Set(pastTeams.map((m) => m.team_id))]
  if (teamIds.length === 0) return new Map()

  // Whole rosters and what each team's players were called in its matches.
  const rosters: Membership[] = []
  const mapNames = new Map<string, Set<string>>()
  for (let i = 0; i < teamIds.length; i += 50) {
    const chunk = teamIds.slice(i, i + 50)
    const { data } = await supabaseAdmin
      .from('team_memberships')
      .select('profile_id, team_id, player_name, teams (name, season_id)')
      .in('team_id', chunk)
    rosters.push(...((data ?? []) as Membership[]))
    const mapRows = await fetchAllRows<{ team_id: string; player_name: string | null }>(() =>
      supabaseAdmin
        .from('player_match_map_stats')
        .select('team_id, player_name')
        .in('team_id', chunk)
        .is('profile_id', null)
        .order('id')
    )
    for (const row of mapRows) {
      const base = statNameBase(row.player_name)
      if (!base) continue
      const set = mapNames.get(row.team_id) ?? new Set()
      set.add(base)
      mapNames.set(row.team_id, set)
    }
  }

  // A name is explained when it is one of the roster's handles or Riot names.
  const rosterProfileIds = [
    ...new Set(rosters.map((m) => m.profile_id).filter((id): id is string => Boolean(id))),
  ]
  const directory = await loadPlayerDirectory(rosterProfileIds)
  const explainedByTeam = new Map<string, string[]>()
  for (const m of rosters) {
    const list = explainedByTeam.get(m.team_id) ?? []
    list.push(m.player_name ?? '')
    const entry = m.profile_id ? directory.get(m.profile_id) : null
    if (entry)
      list.push(entry.riot_name ?? '', ...(entry.riot_ids ?? []), entry.discord_username ?? '')
    explainedByTeam.set(m.team_id, list.filter(Boolean))
  }

  const evidence = new Map<string, TeamEvidence[]>()
  for (const m of pastTeams) {
    if (!m.profile_id) continue
    const t = team(m)!
    const explained = explainedByTeam.get(m.team_id) ?? []
    const unexplained = [...(mapNames.get(m.team_id) ?? [])].filter(
      (base) => !explained.some((name) => compareNames(name, base) === 'exact')
    )
    if (unexplained.length === 0) continue
    const played = [...(mapNames.get(m.team_id) ?? [])]
    const unclaimedSlots = rosters
      .filter((r) => r.team_id === m.team_id && !r.profile_id && r.player_name)
      .map((r) => r.player_name!.trim())
      .filter((name) => !played.some((base) => compareNames(name, base) === 'exact'))
    const list = evidence.get(m.profile_id) ?? []
    const season = seasonById.get(t.season_id)!
    list.push({
      label: `${t.name} (${season.name})`,
      seasonCode: season.code,
      unexplained,
      unclaimedSlots: [...new Set(unclaimedSlots)],
    })
    evidence.set(m.profile_id, list)
  }
  return evidence
}

type StatRowRef = { id: number; profile_id: string | null; player_name: string | null }

/** Every stat row (any batch) whose name base is `base`. */
async function loadRowsForBase(base: string): Promise<StatRowRef[]> {
  const pattern = escapeLike(base)
  const [plain, tagged] = await Promise.all(
    [pattern, `${pattern}#%`].map((p) =>
      fetchAllRows<StatRowRef>(() =>
        supabaseAdmin
          .from('rivals_group_stats')
          .select('id, profile_id, player_name')
          .ilike('player_name', p)
          .order('id')
      )
    )
  )
  return [...plain, ...tagged].filter((r) => statNameBase(r.player_name) === base)
}

async function setProfile(ids: number[], profileId: string | null, onlyFrom: string | null) {
  const changed: number[] = []
  for (let i = 0; i < ids.length; i += 200) {
    let query = supabaseAdmin
      .from('rivals_group_stats')
      .update({ profile_id: profileId })
      .in('id', ids.slice(i, i + 200))
    query = onlyFrom ? query.eq('profile_id', onlyFrom) : query.is('profile_id', null)
    const { data, error } = await query.select('id')
    if (error) throw new StatAliasError(500, `Failed to update stat rows: ${error.message}`)
    changed.push(...(data ?? []).map((r) => r.id as number))
  }
  return changed
}

export type AliasActionResult = {
  rowsChanged: number
  score: { before: number | null; after: number | null } | null
  othersRescored: number
  /** An approved signup's score moved, so the caller should resync #ratings. */
  approvedChanged: boolean
}

/** Re-rate the signup season after a link changes. */
async function rescore(profileId: string): Promise<Omit<AliasActionResult, 'rowsChanged'>> {
  clearPerformanceCache()
  const season = await loadSignupSeason()
  if (!season) return { score: null, othersRescored: 0, approvedChanged: false }
  const { changes, approvedChanged } = await rescoreSeasonSignups(season.id)
  const own = changes.find((c) => c.profileId === profileId) ?? null
  return {
    score: own ? { before: own.before, after: own.after } : null,
    othersRescored: changes.length - (own ? 1 : 0),
    approvedChanged,
  }
}

/** Credit every unlinked stat row under `base` to the player. */
export async function linkStatAlias(input: {
  base: string
  profileId: string
  adminProfileId: string
}): Promise<AliasActionResult> {
  const base = statNameBase(input.base)
  if (!base) throw new StatAliasError(400, 'A stat name is required.')

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('id', input.profileId)
    .maybeSingle()
  if (!profile) throw new StatAliasError(404, 'That player was not found.')

  const rows = await loadRowsForBase(base)
  if (rows.length === 0) throw new StatAliasError(404, `No stats are recorded under "${base}".`)
  if (rows.some((r) => r.profile_id && r.profile_id !== input.profileId)) {
    throw new StatAliasError(409, `Stats under "${base}" already belong to another player.`)
  }

  const pending = rows.filter((r) => !r.profile_id).map((r) => r.id)
  const rowIds = await setProfile(pending, input.profileId, null)
  const names = [...new Set(rows.map((r) => String(r.player_name ?? '').trim()))]

  await logAdminAction({
    adminProfileId: input.adminProfileId,
    actionType: STAT_ALIAS_ACTIONS.linked,
    targetTable: 'profiles',
    targetId: input.profileId,
    details: { base, names, profileId: input.profileId, rowIds },
  })

  return { rowsChanged: rowIds.length, ...(await rescore(input.profileId)) }
}

/** Record that `base` is not this player, so it is not suggested for them again. */
export async function rejectStatAlias(input: {
  base: string
  profileId: string
  adminProfileId: string
}): Promise<void> {
  const base = statNameBase(input.base)
  if (!base || !input.profileId)
    throw new StatAliasError(400, 'A stat name and player are required.')
  const rows = await loadRowsForBase(base)
  await logAdminAction({
    adminProfileId: input.adminProfileId,
    actionType: STAT_ALIAS_ACTIONS.rejected,
    targetTable: 'profiles',
    targetId: input.profileId,
    details: {
      base,
      names: [...new Set(rows.map((r) => String(r.player_name ?? '').trim()))],
      profileId: input.profileId,
    },
  })
}

/** Reverse a link (its rows go back to unlinked) or a rejection (it can be suggested again). */
export async function undoStatAliasDecision(input: {
  actionId: number
  adminProfileId: string
}): Promise<AliasActionResult> {
  const { data: action } = await supabaseAdmin
    .from('admin_actions')
    .select('id, action_type, details')
    .eq('id', input.actionId)
    .maybeSingle()
  const kind =
    action?.action_type === STAT_ALIAS_ACTIONS.linked
      ? 'linked'
      : action?.action_type === STAT_ALIAS_ACTIONS.rejected
        ? 'rejected'
        : null
  if (!action || !kind) throw new StatAliasError(404, 'That decision was not found.')

  const { data: already } = await supabaseAdmin
    .from('admin_actions')
    .select('id')
    .eq('action_type', STAT_ALIAS_ACTIONS.undone)
    .filter('details->>actionId', 'eq', String(action.id))
    .limit(1)
  if (already?.length) throw new StatAliasError(409, 'That decision was already undone.')

  const details = (action.details ?? {}) as DecisionRow['details'] & object
  const profileId = String(details.profileId ?? '')
  let rowsChanged = 0
  if (kind === 'linked') {
    rowsChanged = (await setProfile(details.rowIds ?? [], null, profileId)).length
  }

  await logAdminAction({
    adminProfileId: input.adminProfileId,
    actionType: STAT_ALIAS_ACTIONS.undone,
    targetTable: 'profiles',
    targetId: profileId,
    details: { actionId: action.id, kind, base: details.base, profileId, rowsChanged },
  })

  if (kind === 'rejected') {
    return { rowsChanged, score: null, othersRescored: 0, approvedChanged: false }
  }
  return { rowsChanged, ...(await rescore(profileId)) }
}
