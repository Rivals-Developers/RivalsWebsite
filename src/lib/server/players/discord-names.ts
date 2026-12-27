import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { DiscordApiError, getUser, type DiscordConfig } from '#lib/server/discord-events/api.ts'
import { fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'

/*
 * Keeps saved Discord usernames current. Logins renew themselves, so a regular visitor may
 * never sign in again; the minute sync asks Discord instead, for a sixtieth of the players
 * each run, so everyone is checked once an hour.
 */

export type NameSyncReport = {
  configured: boolean
  checked: number
  renamed: number
  errors: string[]
}

type LinkedProfile = { id: string; discord_id: string; discord_username: string | null }

const sameName = (a: string | null, b: string | null) => a?.toLowerCase() === b?.toLowerCase()

/** The minute of the hour an account is checked, from the creation time inside its Discord id. */
export function checkMinute(discordId: string): number {
  return /^\d+$/.test(discordId) ? Number((BigInt(discordId) >> 22n) % 60n) : -1
}

/**
 * Save a player's current Discord username. Signups still showing the old one follow it, but
 * a different handle the player chose to be reached at stays. Returns whether it changed.
 */
async function applyUsername(profile: LinkedProfile, username: string): Promise<boolean> {
  const old = profile.discord_username
  if (old === username) return false

  // Signups first: if this fails, the profile keeps the old name and the next check retries.
  if (old) {
    const { data, error } = await supabaseAdmin
      .from('player_signups')
      .select('id, discord_handle')
      .eq('profile_id', profile.id)
      .not('discord_handle', 'is', null)
      .order('updated_at', { ascending: false })
    if (error) throw new Error(`Failed to load signups: ${error.message}`)
    const signups = (data ?? []) as { id: string; discord_handle: string }[]
    // Profiles show the last-edited signup's handle, and an update counts as an edit. So when
    // that one is a chosen handle, leave the older signups alone too.
    if (signups[0] && sameName(signups[0].discord_handle, old)) {
      const { error: signupError } = await supabaseAdmin
        .from('player_signups')
        .update({ discord_handle: username })
        .in(
          'id',
          signups.filter((s) => sameName(s.discord_handle, old)).map((s) => s.id)
        )
      if (signupError) throw new Error(`Failed to rename signups: ${signupError.message}`)
    }
  }

  const { error } = await supabaseAdmin
    .from('profiles')
    .update({ discord_username: username })
    .eq('id', profile.id)
  if (error) throw new Error(`Failed to save Discord username: ${error.message}`)
  return true
}

/** Save the username a player just logged in with. */
export async function saveLoginUsername(profileId: string, username: string): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('id, discord_id, discord_username')
    .eq('id', profileId)
    .maybeSingle()
  if (error) throw new Error(`Failed to load profile: ${error.message}`)
  if (data) await applyUsername(data as LinkedProfile, username)
}

/** Check this minute's share of players against Discord. Never throws. */
export async function runNameSync(
  config: DiscordConfig | null,
  now = new Date()
): Promise<NameSyncReport> {
  const report: NameSyncReport = { configured: !!config, checked: 0, renamed: 0, errors: [] }
  if (!config) return report
  try {
    const profiles = await fetchAllRowsByKey<LinkedProfile>(() =>
      supabaseAdmin
        .from('profiles')
        .select('id, discord_id, discord_username')
        .not('discord_id', 'is', null)
    )
    const minute = now.getUTCMinutes()
    for (const profile of profiles.filter((p) => checkMinute(p.discord_id) === minute)) {
      try {
        const user = await getUser(config, profile.discord_id)
        report.checked++
        if (user?.username && (await applyUsername(profile, user.username))) report.renamed++
      } catch (err) {
        report.errors.push((err as Error).message)
        // Rate limited: leave the rest for the next hour.
        if (err instanceof DiscordApiError && err.status === 429) break
      }
    }
  } catch (err) {
    report.errors.push((err as Error).message)
  }
  return report
}
