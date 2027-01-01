import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { fetchAllRowsByKeyResult } from '#lib/server/supabase/fetch-all.ts'
import {
  extractMapRowPuuid,
  rebuildPlayerMatchStats,
  type ProfileRow,
  type RiotAccountRow,
} from '#lib/server/imports/matching.ts'
import {
  loadApprovedRiotAccounts,
  loadIdentityIndex,
  normalizeNameKey,
  type IdentityIndex,
} from '#lib/server/players/identity.ts'
import { isCaptainLike } from '#lib/server/teams/membership.ts'
import { syncSeasonAccoladesSafely } from '#lib/server/accolades/season-sync.ts'
import { regenerateBatchesHoldingMatches } from '#lib/server/stats/from-matches.ts'

const UPDATE_CHUNK = 100

/** Approved Riot accounts (primary, alts, aliases) owned by one profile. */
function getProfileRiotAccounts(profileId: string): Promise<RiotAccountRow[]> {
  return loadApprovedRiotAccounts([profileId])
}

/** Every name a profile is known by: its display name and Riot accounts. */
function profileNamesWithAccounts(profile: ProfileRow, accounts: RiotAccountRow[]): string[] {
  const names = [profile.display_name].map((v) => String(v ?? '').trim()).filter(Boolean)
  for (const account of accounts) {
    if (account.riot_name) {
      names.push(account.riot_name.trim())
      if (account.riot_tag) names.push(`${account.riot_name}#${account.riot_tag}`.trim())
    }
  }
  return Array.from(new Set(names))
}

function profilePuuids(accounts: RiotAccountRow[]): string[] {
  return Array.from(
    new Set(
      accounts
        .map((a) => a.riot_puuid)
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
    )
  )
}

function buildNameOrClauses(names: string[]): string[] {
  const parts = new Set<string>()
  for (const name of names) {
    const trimmed = name.trim()
    if (!trimmed) continue
    const qName = quoteOrValue(trimmed)
    parts.add(`player_name.eq.${qName}`)
    parts.add(`player_name.ilike.${qName}`)
    const base = trimmed.split('#')[0]?.trim() ?? ''
    if (base) {
      const qBase = quoteOrValue(base)
      parts.add(`player_name.eq.${qBase}`)
      parts.add(`player_name.ilike.${qBase}`)
      parts.add(`player_name.ilike.${quoteOrValue(`${base}#%`)}`)
    }
  }
  return Array.from(parts)
}

export type ClaimRelinkResult = {
  teamMembershipsLinked: number
  teamMembershipDuplicatesDeactivated: number
  teamMembershipConflicts: number
  matchMapRowsLinked: number
  matchesRebuilt: number
  rivalsGroupStatsRowsUpdated: number
}

const normalizeMembershipName = normalizeNameKey

function quoteOrValue(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

/** Normalized keys used for roster matching (same idea as membership.ts). */
export function normalizedProfileNameKeys(
  profile: ProfileRow,
  accounts: Array<Pick<RiotAccountRow, 'riot_name'>> = []
): Set<string> {
  return new Set(
    [profile.display_name, ...accounts.map((a) => a.riot_name)]
      .map((value) => normalizeMembershipName(value))
      .filter(Boolean)
  )
}

/**
 * Link or reconcile name-only team memberships after a player's Riot accounts are set.
 * Display names never match here: a player can set theirs to anyone's name.
 *
 * Rosters are exclusive per season, so every rule below applies within the season of
 * the name-only row rather than across the profile's whole history:
 * - No active membership that season: attach the matching name-only row.
 * - Already on that season's team: the name-only row is deactivated as a duplicate.
 * - Already on a different team that season: counted as a conflict (needs admin review).
 * - Captain and manager slots grant team permissions and a Riot ID is not proof of
 *   ownership, so they are always counted as conflicts and never changed here.
 */
export async function relinkTeamMembershipsForClaim(
  profileId: string,
  getIndex: () => Promise<IdentityIndex> = loadIdentityIndex
): Promise<{
  linked: number
  duplicatesDeactivated: number
  conflicts: number
}> {
  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('id', profileId)
    .maybeSingle()

  if (profileError || !profile) {
    throw new Error('Failed to load profile for team relink')
  }

  const accounts = await getProfileRiotAccounts(profileId)
  if (accounts.length === 0) {
    return { linked: 0, duplicatesDeactivated: 0, conflicts: 0 }
  }

  // One active spot per season, so this is a set rather than a single row: a
  // player backfilled into old seasons holds one membership in each.
  const { data: activeMemberships, error: activeErr } = await supabaseAdmin
    .from('team_memberships')
    .select('id, team_id, season_id')
    .eq('profile_id', profileId)
    .eq('is_active', true)
    .is('left_at', null)

  if (activeErr) {
    throw new Error('Failed to load active team membership')
  }

  const { data: nameOnlyRows, error: listErr } = await fetchAllRowsByKeyResult(() =>
    supabaseAdmin
      .from('team_memberships')
      .select('id, team_id, player_name, puuid, profile_id, season_id, role')
      .is('profile_id', null)
      .eq('is_active', true)
      .is('left_at', null)
  )

  if (listErr) {
    throw new Error('Failed to load named team memberships')
  }

  if (!nameOnlyRows || nameOnlyRows.length === 0) {
    return { linked: 0, duplicatesDeactivated: 0, conflicts: 0 }
  }

  // A name two profiles answer to is left alone, and a slot carrying another player's
  // PUUID resolves to them, so it can't claim someone else's spot.
  const index = await getIndex()
  const matching = nameOnlyRows.filter((row) => {
    const typed = row as { player_name?: string | null; puuid?: string | null }
    return index.resolveByAccount(typed.player_name, typed.puuid) === profileId
  })

  const toLink: string[] = []
  const toDeactivate: string[] = []
  let conflicts = 0

  const seasonKey = (value: unknown) => String(value ?? '__none__')
  const linkedSeasons = new Set<string>()
  const activeTeamBySeason = new Map<string, string>()
  for (const row of (activeMemberships ?? []) as Array<{
    team_id?: string | null
    season_id?: string | null
  }>) {
    if (row.team_id) activeTeamBySeason.set(seasonKey(row.season_id), String(row.team_id))
  }

  for (const row of matching) {
    if (isCaptainLike((row as { role?: string | null }).role)) {
      conflicts += 1
      continue
    }
    const teamId = String((row as { team_id?: string }).team_id ?? '')
    const activeTeamId = activeTeamBySeason.get(
      seasonKey((row as { season_id?: string | null }).season_id)
    )

    if (!activeTeamId) {
      const season = seasonKey((row as { season_id?: string | null }).season_id)
      if (linkedSeasons.has(season)) {
        // A second candidate in the same season would collide with the first on
        // the per-season unique index, so it goes to review instead.
        conflicts += 1
        continue
      }
      linkedSeasons.add(season)
      toLink.push(String((row as { id: string }).id))
    } else if (teamId === activeTeamId) {
      // Same season, same team: the named slot is a stand-in for the spot the
      // profile already holds, so it retires rather than duplicating it.
      toDeactivate.push(String((row as { id: string }).id))
    } else {
      conflicts += 1
    }
  }

  let duplicatesDeactivated = 0
  for (let i = 0; i < toDeactivate.length; i += UPDATE_CHUNK) {
    const chunk = toDeactivate.slice(i, i + UPDATE_CHUNK)
    const { data: updated, error: deactErr } = await supabaseAdmin
      .from('team_memberships')
      .update({ is_active: false, left_at: new Date().toISOString() })
      .in('id', chunk)
      .is('profile_id', null)
      .select('id')

    if (deactErr) {
      throw new Error('Failed to deactivate duplicate name-only team memberships')
    }
    duplicatesDeactivated += updated?.length ?? 0
  }

  let linked = 0
  for (let i = 0; i < toLink.length; i += UPDATE_CHUNK) {
    const chunk = toLink.slice(i, i + UPDATE_CHUNK)
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('team_memberships')
      .update({ profile_id: profileId })
      .in('id', chunk)
      .is('profile_id', null)
      .select('id')

    if (updateError) {
      throw new Error('Failed to link named team memberships')
    }
    linked += updated?.length ?? 0
  }

  return {
    linked,
    duplicatesDeactivated,
    conflicts,
  }
}

/**
 * Set profile_id on imported map stat rows where it was null and the CSV name resolves to this profile.
 */
export async function relinkPlayerMatchMapStatsForClaim(
  profileId: string,
  getIndex: () => Promise<IdentityIndex> = loadIdentityIndex
): Promise<{
  rowsLinked: number
  matchIds: string[]
}> {
  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name')
    .eq('id', profileId)
    .maybeSingle()

  if (profileError || !profile) {
    throw new Error('Failed to load profile for match map relink')
  }

  const accounts = await getProfileRiotAccounts(profileId)
  const rawNames = profileNamesWithAccounts(profile as ProfileRow, accounts)
  const puuids = profilePuuids(accounts)

  if (rawNames.length === 0 && puuids.length === 0) {
    return { rowsLinked: 0, matchIds: [] }
  }

  const orParts = buildNameOrClauses(rawNames)
  // Rows imported from Riot carry the source PUUID — in the indexed `puuid`
  // column, and (for the richer breakdown) in metadata. A renamed account still
  // relinks by that key even when no stored name matches.
  for (const puuid of puuids) {
    orParts.push(`puuid.eq.${quoteOrValue(puuid)}`)
    orParts.push(`metadata->>puuid.eq.${quoteOrValue(puuid)}`)
  }

  if (orParts.length === 0) {
    return { rowsLinked: 0, matchIds: [] }
  }

  const { data: candidates, error: candErr } = await fetchAllRowsByKeyResult(() =>
    supabaseAdmin
      .from('player_match_map_stats')
      .select('id, match_id, player_name, puuid, meta_puuid:metadata->>puuid')
      .is('profile_id', null)
      .or(orParts.join(','))
  )

  if (candErr) {
    throw new Error('Failed to load unmatched player match map stats')
  }

  if (!candidates || candidates.length === 0) {
    return { rowsLinked: 0, matchIds: [] }
  }

  // The whole player base, not just this profile: a PUUID or name that belongs to someone else
  // must not be claimed here. (A name two profiles share resolves to neither.)
  const matcher = await getIndex()
  const idsToUpdate: string[] = []

  for (const row of candidates) {
    const typed = row as {
      id: string
      player_name?: string | null
      puuid?: string | null
      meta_puuid?: string | null
    }
    const name = String(typed.player_name ?? '')
    const rowPuuid =
      extractMapRowPuuid({
        puuid: typed.puuid,
        metadata: typed.meta_puuid ? { puuid: typed.meta_puuid } : null,
      }) ?? null

    if (matcher.resolve(name, rowPuuid) === profileId) {
      idsToUpdate.push(String(typed.id))
    }
  }

  if (idsToUpdate.length === 0) {
    return { rowsLinked: 0, matchIds: [] }
  }

  let rowsLinked = 0
  const matchIds = new Set<string>()
  for (let i = 0; i < idsToUpdate.length; i += UPDATE_CHUNK) {
    const chunk = idsToUpdate.slice(i, i + UPDATE_CHUNK)
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('player_match_map_stats')
      .update({ profile_id: profileId })
      .in('id', chunk)
      .is('profile_id', null)
      .select('id, match_id')

    if (updErr) {
      throw new Error('Failed to update player match map stats with profile id')
    }
    rowsLinked += updated?.length ?? 0
    for (const row of updated ?? []) {
      const mid = (row as { match_id?: string | null }).match_id
      if (mid) matchIds.add(String(mid))
    }
  }

  return { rowsLinked, matchIds: Array.from(matchIds) }
}

export async function syncRivalsGroupStatsByProfileNames(
  profileId: string,
  getIndex: () => Promise<IdentityIndex> = loadIdentityIndex
): Promise<number> {
  const { data: profile, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('id, display_name')
    .eq('id', profileId)
    .maybeSingle()

  if (profileError || !profile) {
    throw new Error('Failed to load profile for rivals group stats sync')
  }

  const accounts = await getProfileRiotAccounts(profileId)
  const names = profileNamesWithAccounts(profile as ProfileRow, accounts)
  const orParts = buildNameOrClauses(names)
  if (orParts.length === 0) return 0

  const { data: candidates, error: findErr } = await fetchAllRowsByKeyResult(() =>
    supabaseAdmin
      .from('rivals_group_stats')
      .select('id, player_name')
      .is('profile_id', null)
      .or(orParts.join(','))
  )

  if (findErr) {
    console.warn('syncRivalsGroupStatsByProfileNames failed:', findErr)
    return 0
  }

  if (!candidates || candidates.length === 0) return 0

  // Only the rows this profile resolves to: a name shared with another player stays unclaimed.
  const index = await getIndex()
  const ids = candidates
    .filter(
      (row) => index.resolve((row as { player_name?: string | null }).player_name) === profileId
    )
    .map((row) => (row as { id: string }).id)
  if (ids.length === 0) return 0

  let total = 0
  for (let i = 0; i < ids.length; i += UPDATE_CHUNK) {
    const chunk = ids.slice(i, i + UPDATE_CHUNK)
    const { data: updated, error } = await supabaseAdmin
      .from('rivals_group_stats')
      .update({ profile_id: profileId })
      .in('id', chunk)
      .is('profile_id', null)
      .select('id')

    if (error) {
      console.warn('syncRivalsGroupStatsByProfileNames update failed:', error)
      continue
    }
    total += updated?.length ?? 0
  }

  return total
}

/**
 * Full post-claim relink: roster, per-map match stats, series aggregates, leaderboard imports.
 */
export async function claimRelinkAfterProfileUpdate(profileId: string): Promise<ClaimRelinkResult> {
  let indexPromise: Promise<IdentityIndex> | null = null
  const getIndex = () => (indexPromise ??= loadIdentityIndex())

  const team = await relinkTeamMembershipsForClaim(profileId, getIndex)
  if (team.conflicts > 0) {
    console.warn(
      `[claimRelink] team membership conflicts (${team.conflicts}) for profile ${profileId} — needs admin review`
    )
  }

  const map = await relinkPlayerMatchMapStatsForClaim(profileId, getIndex)
  // Rebuild series stats for matches we just linked, and also for any match that already had
  // this profile_id on map rows (e.g. SQL backfill or prior claim) where rebuild never ran.
  const matchIdsToRebuild = new Set<string>(map.matchIds)
  const { data: existingMapRows, error: existingMapErr } = await supabaseAdmin
    .from('player_match_map_stats')
    .select('match_id')
    .eq('profile_id', profileId)

  if (existingMapErr) {
    console.warn('claimRelink: failed to list map stats by profile for rebuild:', existingMapErr)
  } else {
    for (const row of existingMapRows ?? []) {
      const mid = (row as { match_id?: string | null }).match_id
      if (mid) matchIdsToRebuild.add(String(mid))
    }
  }

  for (const matchId of matchIdsToRebuild) {
    try {
      await rebuildPlayerMatchStats(matchId)
    } catch (e) {
      console.warn('rebuildPlayerMatchStats failed:', matchId, e)
    }
  }

  const { error: rpcError } = await supabaseAdmin.rpc('rematch_rivals_group_stats', {
    batch_id: null,
  })
  if (rpcError) {
    console.warn('rematch_rivals_group_stats failed:', rpcError)
  }

  let rivalsExtra = 0
  try {
    rivalsExtra = await syncRivalsGroupStatsByProfileNames(profileId, getIndex)
  } catch (e) {
    console.warn('syncRivalsGroupStatsByProfileNames failed:', e)
  }

  // Newly linked roster spots or match stats can put this player on a past
  // season's podium. Only then: this runs on every login.
  if (team.linked > 0 || map.rowsLinked > 0) {
    await syncSeasonAccoladesSafely({ profileId })
  }

  // Generated stat batches are snapshots of the map rows, so the ones built
  // before this link still list the newly linked account on a line of its own.
  if (map.rowsLinked > 0) {
    await regenerateBatchesHoldingMatches(map.matchIds)
  }

  return {
    teamMembershipsLinked: team.linked,
    teamMembershipDuplicatesDeactivated: team.duplicatesDeactivated,
    teamMembershipConflicts: team.conflicts,
    matchMapRowsLinked: map.rowsLinked,
    matchesRebuilt: matchIdsToRebuild.size,
    rivalsGroupStatsRowsUpdated: rivalsExtra,
  }
}
