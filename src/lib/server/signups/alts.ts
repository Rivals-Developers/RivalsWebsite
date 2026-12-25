import { RiotAccountError, addAltRiotAccount } from '#lib/server/players/riot-accounts.ts'
import {
  newRiotIdsFromTrackerLinks,
  riotIdFromTrackerUrl,
  riotIdKey,
} from '#lib/players/tracker-url.ts'
import { fetchAccount } from '#lib/server/riot/henrik.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/**
 * A stored tracker link. `riotIdNotFound` is set by the server when Riot has no
 * account with the link's Riot ID (renamed, or a typo), so later runs skip it.
 * The signup form sends bare URLs, so a player's edit clears the flag and the
 * link is tried again.
 */
export type StoredTrackerLink = { url: string; label?: string; riotIdNotFound?: boolean }

export type AltFailure = {
  riotId: string
  /** Why it could not be added, in words for the player or an admin. */
  reason: string
  /** Riot has no account by this ID: retrying will not help. */
  notFound: boolean
}

function failureReason(err: unknown): { reason: string; notFound: boolean } {
  if (err instanceof RiotAccountError) {
    if (err.status === 404) {
      return { reason: 'No Riot account by that ID: renamed, or a typo.', notFound: true }
    }
    if (err.status === 429) {
      return { reason: 'Riot lookup was rate limited. Try again later.', notFound: false }
    }
    if (err.status >= 500) {
      return { reason: 'Riot lookup failed. Try again later.', notFound: false }
    }
    return { reason: err.message, notFound: false }
  }
  return { reason: 'Could not be saved. Try again later.', notFound: false }
}

async function addAlts(
  profileId: string,
  riotIds: Array<{ name: string; tag: string }>
): Promise<AltFailure[]> {
  const failed: AltFailure[] = []

  // Riot is slow (up to 10 seconds a lookup), so all of them are asked at once. The
  // saves stay in turn: two links can be the same account under an old and a new name.
  const lookups = riotIds.map((riotId) => {
    const account = fetchAccount(riotId.name, riotId.tag)
    account.catch(() => {}) // Reported below, when its turn comes.
    return { riotId, account }
  })
  for (const { riotId, account } of lookups) {
    try {
      await addAltRiotAccount({ profileId, riotName: riotId.name, riotTag: riotId.tag, account })
    } catch (err) {
      console.warn('addAlts: skipped', riotId, err)
      failed.push({ riotId: `${riotId.name}#${riotId.tag}`, ...failureReason(err) })
    }
  }

  return failed
}

/** The links whose Riot ID is in `notFound` (keys from `riotIdKey`), flagged. */
function flagNotFound<T extends StoredTrackerLink>(links: T[], notFound: Set<string>): T[] {
  return links.map((link) => {
    const riotId = riotIdFromTrackerUrl(link.url)
    return riotId && notFound.has(riotIdKey(riotId.name, riotId.tag))
      ? { ...link, riotIdNotFound: true }
      : link
  })
}

function notFoundKeys(failures: AltFailure[]): Set<string> {
  return new Set(failures.filter((f) => f.notFound).map((f) => f.riotId.toLowerCase()))
}

/**
 * Add each tracker link that points at another Riot ID as a pending alt. Links
 * to other sites stay plain links. Never throws: the signup is already saved,
 * so an alt that cannot be added is returned for the player to be told about.
 * Links Riot has no account for are flagged on the saved signup.
 */
export async function addAltsFromTrackerLinks(
  signup: { profileId: string; seasonId: string },
  primary: { riotName: string; riotTag: string },
  links: StoredTrackerLink[]
): Promise<AltFailure[]> {
  const known = [riotIdKey(primary.riotName, primary.riotTag)]
  const failures = await addAlts(signup.profileId, newRiotIdsFromTrackerLinks(links, known))

  const notFound = notFoundKeys(failures)
  if (notFound.size > 0) {
    const { error } = await supabaseAdmin
      .from('player_signups')
      .update({ tracker_links: flagNotFound(links, notFound) })
      .eq('profile_id', signup.profileId)
      .eq('season_id', signup.seasonId)
    if (error) console.warn('addAltsFromTrackerLinks: could not flag links', error)
  }
  return failures
}

/**
 * The same for signups already saved. Riot IDs on the profile in any status are
 * left alone, so a rejected alt stays rejected and a repeat run looks nothing up;
 * so are links already flagged as not found. Returns the alts that could not be
 * added, and flags the ones Riot has no account for.
 */
export async function addAltsForSignups(
  signups: Array<{
    id: string
    profile_id: string
    tracker_links: StoredTrackerLink[] | null
  }>
): Promise<Array<AltFailure & { signupId: string }>> {
  const { data, error } = await supabaseAdmin
    .from('riot_accounts')
    .select('profile_id, riot_name, riot_tag')
    .in('profile_id', [...new Set(signups.map((s) => s.profile_id))])
  if (error) throw new Error('Failed to load Riot accounts')

  const known = new Map<string, string[]>()
  for (const a of data ?? []) {
    const keys = known.get(a.profile_id) ?? []
    keys.push(riotIdKey(a.riot_name, a.riot_tag ?? ''))
    known.set(a.profile_id, keys)
  }

  const failures: Array<AltFailure & { signupId: string }> = []
  for (const signup of signups) {
    const links = signup.tracker_links ?? []
    const riotIds = newRiotIdsFromTrackerLinks(
      links.filter((link) => !link.riotIdNotFound),
      known.get(signup.profile_id) ?? []
    )
    const failed = await addAlts(signup.profile_id, riotIds)
    for (const failure of failed) failures.push({ signupId: signup.id, ...failure })

    const notFound = notFoundKeys(failed)
    if (notFound.size > 0) {
      const flagged = flagNotFound(links, notFound)
      const { error: flagError } = await supabaseAdmin
        .from('player_signups')
        .update({ tracker_links: flagged })
        .eq('id', signup.id)
      if (flagError) console.warn('addAltsForSignups: could not flag links', flagError)
      else signup.tracker_links = flagged
    }
  }
  return failures
}
