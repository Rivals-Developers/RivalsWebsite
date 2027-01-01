import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'
import {
  baseNameKey,
  buildIdentityIndex,
  loadApprovedRiotAccounts,
  loadIdentityIndex,
  loadProfileNames,
  normalizeNameKey,
  type IdentityIndex,
} from '#lib/server/players/identity.ts'
import { average, sum } from '#lib/server/math.ts'

type TeamRow = {
  id: string
  name: string
  tag: string | null
  metadata?: Record<string, unknown> | null
  approval_status?: string | null
}

export type { ProfileRow, RiotAccountRow } from '#lib/server/players/identity.ts'

/** Kept as aliases: the normalization lives with the identity resolver. */
export const normalizeImportKey = normalizeNameKey
export const normalizeBaseName = baseNameKey

function metadataStringList(
  metadata: Record<string, unknown> | null | undefined,
  key: string
): string[] {
  const raw = metadata?.[key]
  if (!Array.isArray(raw)) return []
  return raw.map((value) => String(value ?? '').trim()).filter(Boolean)
}

/**
 * Resolve an imported player row to a profile, by PUUID first and then by name.
 * See `#lib/server/players/identity` for the rules.
 */
export const buildProfileMatcher = buildIdentityIndex

/**
 * The league-wide resolver, falling back to `roster` for a name the league finds ambiguous.
 * A PUUID owned by anyone in the league is never handed to the roster, so a sub's row can't
 * be claimed by a rostered player who shares their name.
 */
export function withRosterFallback(league: IdentityIndex, roster: IdentityIndex): IdentityIndex {
  const withFallback =
    (method: 'resolve' | 'resolveByAccount'): IdentityIndex['resolve'] =>
    (playerName, puuid) => {
      const owner = league[method](playerName, puuid)
      if (owner) return owner
      if (puuid && league.resolveByPuuid(puuid)) return null
      return roster[method](playerName, puuid)
    }
  return {
    resolve: withFallback('resolve'),
    resolveByAccount: withFallback('resolveByAccount'),
    resolveByPuuid: (puuid) => league.resolveByPuuid(puuid),
  }
}

/**
 * A looser key for team names: accents, spacing and punctuation dropped, so a
 * sheet's "2FNTASTIC2FURIOUS" or "Krüise Esports" still finds
 * "2FNTASTIC 2FURIOUS" / "Kruise Esports".
 */
function compactTeamKey(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * Edit distance between two strings: insertions, deletions, substitutions and
 * swapped neighbouring letters ("huose" for "house") each count as one.
 */
function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  )
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      }
    }
  }
  return d[a.length][b.length]
}

export function buildTeamMatcher(teams: TeamRow[]) {
  const byMatchName = new Map<string, TeamRow>()
  const byLeaderboardTag = new Map<string, TeamRow>()
  // Compact keys are only trusted when one team owns them; `null` marks a
  // key two teams share, which must not resolve to either.
  const byCompactName = new Map<string, TeamRow | null>()
  const addCompact = (key: string, team: TeamRow) => {
    if (!key) return
    const existing = byCompactName.get(key)
    if (existing === undefined) byCompactName.set(key, team)
    else if (existing && existing.id !== team.id) byCompactName.set(key, null)
  }

  for (const team of teams) {
    const nameKey = normalizeImportKey(team.name)
    if (nameKey) byMatchName.set(nameKey, team)
    addCompact(compactTeamKey(team.name), team)

    const tagKey = normalizeImportKey(team.tag)
    if (tagKey) byLeaderboardTag.set(tagKey, team)

    for (const alias of metadataStringList(team.metadata ?? null, 'match_import_names')) {
      const aliasKey = normalizeImportKey(alias)
      if (aliasKey) byMatchName.set(aliasKey, team)
      addCompact(compactTeamKey(alias), team)
    }

    for (const alias of metadataStringList(team.metadata ?? null, 'leaderboard_import_tags')) {
      const aliasKey = normalizeImportKey(alias)
      if (aliasKey) byLeaderboardTag.set(aliasKey, team)
    }
  }

  return {
    byMatchName(name: string): TeamRow | null {
      return (
        byMatchName.get(normalizeImportKey(name)) ?? byCompactName.get(compactTeamKey(name)) ?? null
      )
    },
    byLeaderboardTag(tag: string): TeamRow | null {
      return byLeaderboardTag.get(normalizeImportKey(tag)) ?? null
    },
    /**
     * A team whose name is a near miss — a typo such as "Sh0dify Rebillion"
     * for "Sh0dify Rebellion". Allows one edit per eight characters (at most
     * three), and only resolves when a single team is closest, so two
     * similarly named teams are never guessed between.
     */
    byCloseName(name: string): TeamRow | null {
      const key = compactTeamKey(name)
      if (key.length < 5) return null
      const limit = Math.min(3, Math.floor(key.length / 8) || 1)
      let best: TeamRow | null = null
      let bestDistance = Infinity
      let tied = false
      for (const [candidate, team] of byCompactName) {
        if (!team || Math.abs(candidate.length - key.length) > limit) continue
        const d = editDistance(key, candidate)
        if (d > limit) continue
        if (d < bestDistance) {
          best = team
          bestDistance = d
          tied = false
        } else if (d === bestDistance && best?.id !== team.id) {
          tied = true
        }
      }
      return tied ? null : best
    },
  }
}

/**
 * Approved teams for name matching. Pass `seasonId` to match only that season's
 * teams: team names carry over between seasons, so an unscoped lookup can
 * resolve a backfilled match onto the same-named team from another season.
 */
export async function getApprovedTeamsForImports(seasonId?: string | null) {
  let query = supabaseAdmin
    .from('teams')
    .select('id, name, tag, metadata, approval_status')
    .eq('approval_status', 'approved')
  if (seasonId) query = query.eq('season_id', seasonId)

  const { data, error } = await query
  if (error) throw new Error('Failed to load teams')
  return (data ?? []) as TeamRow[]
}

export const getProfilesForImports = loadProfileNames

/** Approved, owned Riot accounts (primary, alts, aliases) for profile matching. */
export function getRiotAccountsForImports() {
  return loadApprovedRiotAccounts()
}

export function parseMatchCsvDate(value: string): string {
  const raw = String(value ?? '').trim()
  const dmy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/)
  if (dmy) {
    const year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3])
    const month = Number(dmy[2])
    const day = Number(dmy[1])
    const iso = new Date(Date.UTC(year, month - 1, day, 0, 0, 0))
    if (Number.isFinite(iso.getTime())) return iso.toISOString()
  }

  const parsed = new Date(raw)
  if (!Number.isFinite(parsed.getTime())) {
    throw new Error('Invalid match date in CSV')
  }
  return parsed.toISOString()
}

function quoteOrValue(value: string): string {
  // PostgREST filter syntax supports quoted values.
  // Double quotes inside are escaped by doubling.
  return `"${value.replaceAll('"', '""')}"`
}

const UPDATE_CHUNK = 100

/** Extract the PUUID carried on a map stat row (dedicated column first, then metadata). */
export function extractMapRowPuuid(row: {
  puuid?: string | null
  metadata?: unknown
}): string | null {
  if (typeof row.puuid === 'string' && row.puuid.trim()) return row.puuid.trim()
  if (row.metadata && typeof row.metadata === 'object') {
    const p = (row.metadata as Record<string, unknown>).puuid
    if (typeof p === 'string' && p.trim()) return p.trim()
  }
  return null
}

/**
 * Backfill player_match_map_stats.profile_id for previously-imported map stats.
 *
 * Match imports commonly arrive before the player has claimed their Riot base name.
 * When the profile later gains a Riot account or alias, we can relink those
 * historic imported rows and rebuild player_match_stats so match history appears
 * on the claimed player page.
 */
export async function rematchPlayerMatchMapStatsForBase(
  profileId: string,
  baseName: string,
  getIndex: () => Promise<IdentityIndex> = loadIdentityIndex,
  /** Rows of `matchId` may also resolve by that match's rosters when the league name is shared. */
  rosterScope?: { matchId: string; roster: IdentityIndex }
) {
  const base = String(baseName ?? '').trim()
  if (!base) return { updated: 0, rebuiltMatches: 0 }

  const baseQuoted = quoteOrValue(base)
  const baseTagLikeQuoted = quoteOrValue(`${base}#%`)

  const { data: candidates, error: findError } = await fetchAllRowsResult(() =>
    supabaseAdmin
      .from('player_match_map_stats')
      .select('id, match_id, player_name, puuid, metadata')
      .is('profile_id', null)
      .or(
        `player_name.eq.${baseQuoted},player_name.ilike.${baseQuoted},player_name.ilike.${baseTagLikeQuoted}`
      )
      .order('id')
  )

  if (findError) {
    console.warn('rematchPlayerMatchMapStatsForBase load failed:', findError.message)
    return { updated: 0, rebuiltMatches: 0 }
  }

  if (!candidates || candidates.length === 0) {
    return { updated: 0, rebuiltMatches: 0 }
  }

  // Resolve against the full player base so rows carrying another player's PUUID
  // or a name shared by two profiles are never claimed here.
  const index = await getIndex()
  const matchIndex = rosterScope && withRosterFallback(index, rosterScope.roster)
  const idsToUpdate: string[] = []
  for (const row of candidates) {
    const name = String((row as { player_name?: string | null }).player_name ?? '')
    const rowPuuid = extractMapRowPuuid(row as { puuid?: string | null; metadata?: unknown })
    const rowMatchId = String((row as { match_id?: string | null }).match_id ?? '')
    const resolver =
      rosterScope && matchIndex && rowMatchId === rosterScope.matchId ? matchIndex : index
    if (resolver.resolve(name, rowPuuid) === profileId) {
      idsToUpdate.push(String((row as { id: string }).id))
    }
  }

  if (idsToUpdate.length === 0) {
    return { updated: 0, rebuiltMatches: 0 }
  }

  const matchIds = new Set<string>()
  let updatedCount = 0
  for (let i = 0; i < idsToUpdate.length; i += UPDATE_CHUNK) {
    const chunk = idsToUpdate.slice(i, i + UPDATE_CHUNK)
    const { data: updatedRows, error: updateError } = await supabaseAdmin
      .from('player_match_map_stats')
      .update({ profile_id: profileId })
      .in('id', chunk)
      .is('profile_id', null)
      .select('match_id')

    if (updateError) {
      console.warn(
        'rematchPlayerMatchMapStatsForBase update failed:',
        updateError.message,
        updateError.details,
        updateError.hint
      )
      continue
    }

    updatedCount += (updatedRows ?? []).length
    for (const r of updatedRows ?? []) {
      const mid = String((r as { match_id?: string | null }).match_id ?? '')
      if (mid) matchIds.add(mid)
    }
  }

  for (const matchId of matchIds) {
    await rebuildPlayerMatchStats(matchId)
  }

  return { updated: updatedCount, rebuiltMatches: matchIds.size }
}

const SERIES_STAT_FIELDS = [
  'games',
  'games_won',
  'games_lost',
  'rounds',
  'rounds_won',
  'rounds_lost',
  'acs',
  'kd',
  'kast_pct',
  'adr',
  'kills',
  'deaths',
  'assists',
  'fk',
  'fd',
  'hs_pct',
  'econ_rating',
  'kpg',
  'kpr',
  'dpg',
  'dpr',
  'apg',
  'apr',
  'fkpg',
  'fdpg',
  'plants',
  'plants_per_game',
  'defuses',
  'defuses_per_game',
] as const

/** A player's stats on one map, as the series totals read them. */
export type MapStatForTotals = {
  profile_id: string | null
  team_id: string | null
  player_name: string | null
  agents: string | null
} & Record<(typeof SERIES_STAT_FIELDS)[number], number | null>

/** `player_match_stats` rows for a match: each claimed player's maps added up. */
export function seriesPlayerTotals(matchId: string, mapStats: MapStatForTotals[]) {
  const grouped = new Map<string, MapStatForTotals[]>()
  for (const row of mapStats) {
    if (!row.profile_id || !row.team_id) continue
    const current = grouped.get(row.profile_id) ?? []
    current.push(row)
    grouped.set(row.profile_id, current)
  }

  return Array.from(grouped.entries()).map(([profileId, entries]) => ({
    match_id: matchId,
    profile_id: profileId,
    team_id: entries[0].team_id,
    status: 'approved',
    reviewed_at: new Date().toISOString(),
    agents: Array.from(
      new Set(
        entries
          .flatMap((entry) => String(entry.agents ?? '').split(/\s+/))
          .map((value) => value.trim())
          .filter(Boolean)
      )
    ).join(' '),
    games: sum(entries.map((entry) => entry.games)),
    games_won: sum(entries.map((entry) => entry.games_won)),
    games_lost: sum(entries.map((entry) => entry.games_lost)),
    rounds: sum(entries.map((entry) => entry.rounds)),
    rounds_won: sum(entries.map((entry) => entry.rounds_won)),
    rounds_lost: sum(entries.map((entry) => entry.rounds_lost)),
    acs: average(entries.map((entry) => entry.acs)),
    kd: average(entries.map((entry) => entry.kd)),
    kast_pct: average(entries.map((entry) => entry.kast_pct)),
    adr: average(entries.map((entry) => entry.adr)),
    kills: sum(entries.map((entry) => entry.kills)),
    deaths: sum(entries.map((entry) => entry.deaths)),
    assists: sum(entries.map((entry) => entry.assists)),
    fk: sum(entries.map((entry) => entry.fk)),
    fd: sum(entries.map((entry) => entry.fd)),
    hs_pct: average(entries.map((entry) => entry.hs_pct)),
    econ_rating: average(entries.map((entry) => entry.econ_rating)),
    kpg: average(entries.map((entry) => entry.kpg)),
    kpr: average(entries.map((entry) => entry.kpr)),
    dpg: average(entries.map((entry) => entry.dpg)),
    dpr: average(entries.map((entry) => entry.dpr)),
    apg: average(entries.map((entry) => entry.apg)),
    apr: average(entries.map((entry) => entry.apr)),
    fkpg: average(entries.map((entry) => entry.fkpg)),
    fdpg: average(entries.map((entry) => entry.fdpg)),
    plants: sum(entries.map((entry) => entry.plants)),
    plants_per_game: average(entries.map((entry) => entry.plants_per_game)),
    defuses: sum(entries.map((entry) => entry.defuses)),
    defuses_per_game: average(entries.map((entry) => entry.defuses_per_game)),
    metadata: {
      imported_from_map_stats: true,
      player_name: entries[0].player_name ?? null,
      map_count: entries.length,
    },
  }))
}

/** Recompute a match's series totals from its map stats, replacing them in one transaction. */
export async function rebuildPlayerMatchStats(matchId: string) {
  const { data: mapStats, error: mapStatsError } = await supabaseAdmin
    .from('player_match_map_stats')
    .select(`profile_id, team_id, player_name, agents, ${SERIES_STAT_FIELDS.join(', ')}`)
    .eq('match_id', matchId)
    .order('id')

  if (mapStatsError) throw new Error('Failed to load imported map stats')

  const { error: replaceError } = await supabaseAdmin.rpc('replace_player_match_stats', {
    p_match_id: matchId,
    p_rows: seriesPlayerTotals(matchId, (mapStats ?? []) as unknown as MapStatForTotals[]),
  })
  if (replaceError) throw new Error('Failed to rebuild series player stats')
}
