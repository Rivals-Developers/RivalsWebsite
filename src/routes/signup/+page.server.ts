import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { redirect, fail } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { invalidateProfileRole } from '#lib/server/cache.ts'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { normalizeRiotBase, isValidRiotBase, normalizeRiotTag } from '#lib/server/riot-id.ts'
import {
  effectiveValue,
  normalizeDiscordHandle,
  normalizeTrackerLinks,
  MAX_TRACKER_LINKS,
} from '#lib/server/signups/index.ts'
import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'
import { loadSignupRatings } from '#lib/server/signups/ratings-list.ts'
import { riotIdOwnedByOther, upsertPrimaryRiotAccount } from '#lib/server/players/riot-accounts.ts'
import { lookupPlayer } from '#lib/server/players/directory.ts'
import { addAltsFromTrackerLinks } from '#lib/server/signups/alts.ts'
import { trackerProfileUrl } from '#lib/players/tracker-url.ts'

const SIGNUP_COLUMNS = `
  id,
  profile_id,
  discord_handle,
  tracker_links,
  current_rank,
  peak_rank,
  computed_value,
  manual_value_override,
  manual_adjustment,
  status,
  admin_notes,
  created_at,
  updated_at
`

async function loadSignupRow(profileId: string, seasonId: string) {
  const { data } = await supabaseAdmin
    .from('player_signups')
    .select(SIGNUP_COLUMNS)
    .eq('profile_id', profileId)
    .eq('season_id', seasonId)
    .maybeSingle()
  return data
}

export const load = async ({ locals }: { locals: App.Locals }) => {
  await requireNavPage(locals, 'signup')
  /**
   * Signed-out visitors get the page, not a bounce to Discord. Sending them
   * straight into an OAuth redirect means the first thing a prospective player
   * sees is a consent screen for a site they have not looked at yet — the page
   * asks them to sign in over the top of the form instead.
   */
  if (!locals.user) {
    const signupSeason = await loadSignupSeason()
    return {
      signedIn: false,
      profile: {
        id: null,
        display_name: null,
        riot_name: null,
        riot_tag: null,
        discord_handle: null,
        tracker_url: null,
      },
      signupSeason,
      signup: null,
      maxTrackerLinks: MAX_TRACKER_LINKS,
      ratings: signupSeason ? await loadSignupRatings(signupSeason, { isAdmin: false }) : null,
      capPublic: isCalculatorOpen(signupSeason),
    }
  }

  const [profile, signupSeason] = await Promise.all([
    requireProfile(locals.user),
    loadSignupSeason(),
  ])

  const [player, existing, ratings] = await Promise.all([
    // The Riot ID and Discord details the form pre-fills.
    lookupPlayer({ profileId: profile.id }),
    signupSeason ? loadSignupRow(profile.id, signupSeason.id) : null,
    signupSeason
      ? loadSignupRatings(signupSeason, { isAdmin: locals.user.role === 'admin' })
      : null,
  ])

  return {
    signedIn: true,
    profile: {
      id: profile.id,
      display_name: profile.display_name ?? null,
      riot_name: player?.riot_name ?? null,
      riot_tag: player?.riot_tag ?? null,
      // The handle from their last signup first, then their Discord login's.
      discord_handle:
        player?.latest_signup_discord_handle ??
        player?.discord_username ??
        locals.user.discord_username ??
        null,
      // The tracker link their profile shows, from the primary Riot account.
      tracker_url: trackerProfileUrl(player?.riot_name, player?.riot_tag),
    },
    signupSeason,
    // The value shown to the player includes any admin adjustment. Ratings stay
    // private until they are released (frozen) when the team calculator opens.
    signup: existing && {
      ...existing,
      // The Riot ID is the player's primary account, not a copy kept on the signup.
      display_name: player?.riot_name ?? null,
      riot_tag: player?.riot_tag ?? null,
      computed_value: null,
      manual_value_override: null,
      manual_adjustment: null,
      assigned_value:
        isCalculatorOpen(signupSeason) || locals.user.role === 'admin'
          ? effectiveValue(existing)
          : null,
    },
    ratingsReleaseAt: signupSeason?.calculator_opens_at ?? null,
    maxTrackerLinks: MAX_TRACKER_LINKS,
    ratings,
    // The cap's numbers and the most-Immortals rule are announced when the calculator opens.
    capPublic: isCalculatorOpen(signupSeason) || locals.user.role === 'admin',
  }
}

export const actions = {
  /**
   * Create or update the signed-in player's signup for the season currently taking signups.
   *
   * Rank and tracker scores are deliberately NOT accepted here — those are
   * set by an admin from the tracker links the player provides, so a player
   * cannot inflate their own rating.
   */
  submit: async ({ locals, request }: { locals: App.Locals; request: Request }) => {
    if (!locals.user) throw redirect(303, '/auth/login?returnTo=/signup')
    const profile = await requireProfile(locals.user)

    const form = await request.formData()

    const riotId = normalizeRiotBase(form.get('riotId'))
    if (!isValidRiotBase(riotId)) {
      return fail(400, {
        success: false,
        message: 'Enter a valid Riot ID name (3–24 characters, no #tag).',
      })
    }

    // Name and tag arrive separately; every Riot API needs the pair.
    const riotTag = normalizeRiotTag(form.get('riotTag'))
    if (!riotTag) {
      return fail(400, {
        success: false,
        message: 'Enter your Riot tagline — the part after the # (3–5 characters).',
      })
    }

    const discordHandle = normalizeDiscordHandle(form.get('discordHandle'))
    if (!discordHandle) {
      return fail(400, {
        success: false,
        message: 'Enter your Discord handle so captains and admins can reach you.',
      })
    }

    // Labels are derived from each URL's hostname, so only the URL is collected.
    const trackerLinks = normalizeTrackerLinks(
      form.getAll('trackerUrl').map((url) => ({ label: '', url: String(url) }))
    )

    if (trackerLinks.length === 0) {
      return fail(400, {
        success: false,
        message: 'Add at least one tracker link so an admin can verify your rank.',
      })
    }

    const signupSeason = await loadSignupSeason()
    if (!signupSeason) {
      return fail(400, {
        success: false,
        message: 'Signups are closed right now.',
      })
    }

    // One signup per player per season. An approved signup is locked so a
    // player cannot quietly change their details after being rated.
    const existing = await loadSignupRow(profile.id, signupSeason.id)
    if (existing?.status === 'approved') {
      return fail(409, {
        success: false,
        message:
          'Your signup has been approved and can no longer be edited. Contact an admin if something needs changing.',
      })
    }

    // The Riot ID must not already belong to someone else.
    if (await riotIdOwnedByOther(riotId, riotTag, profile.id)) {
      return fail(409, {
        success: false,
        message: 'That Riot ID is already linked to another account.',
      })
    }

    // The Riot ID is stored once, as the player's primary Riot account (PUUID
    // captured best-effort); the signup reads it from there.
    try {
      await upsertPrimaryRiotAccount({ profileId: profile.id, riotName: riotId, riotTag })
    } catch (err) {
      console.error('Failed to save primary Riot account on signup:', err)
      return fail(500, { success: false, message: 'Failed to save your Riot ID. Try again.' })
    }

    const payload = {
      profile_id: profile.id,
      season_id: signupSeason.id,
      discord_handle: discordHandle,
      tracker_links: trackerLinks,
      // Editing returns the signup to review.
      status: 'pending' as const,
      // The Riot ID may have changed, so the game count no longer applies.
      v26_comp_games: null,
      v26_comp_games_account: null,
      v26_comp_games_checked_at: null,
      // Likewise the alt check: the tracker links may have changed too.
      alt_check: null,
    }

    const { error: upsertError } = await supabaseAdmin
      .from('player_signups')
      .upsert(payload, { onConflict: 'profile_id,season_id' })

    if (upsertError) {
      console.error('Failed to save signup:', upsertError)
      return fail(500, { success: false, message: 'Failed to save your signup. Try again.' })
    }

    // Seed the chosen display name from the Riot name, but only while the player
    // has not set one of their own — the flag flips when they edit it directly.
    await supabaseAdmin
      .from('profiles')
      .update({ display_name: riotId })
      .eq('id', profile.id)
      .eq('display_name_is_custom', false)
    invalidateProfileRole(locals.user?.sub)

    const failedAlts = await addAltsFromTrackerLinks(
      { profileId: profile.id, seasonId: signupSeason.id },
      { riotName: riotId, riotTag },
      trackerLinks
    )

    const saved = existing
      ? 'Signup updated. An admin will review it again.'
      : 'Signup submitted. An admin will review it shortly.'

    return {
      success: true,
      message: failedAlts.length
        ? `${saved} These accounts could not be added as alts: ${failedAlts
            .map((f) => `${f.riotId} (${f.reason})`)
            .join(', ')}`
        : saved,
    }
  },

  /** Withdraw a signup that has not been approved yet. */
  withdraw: async ({ locals }: { locals: App.Locals }) => {
    if (!locals.user) throw redirect(303, '/auth/login?returnTo=/signup')
    const profile = await requireProfile(locals.user)

    const signupSeason = await loadSignupSeason()
    if (!signupSeason) {
      return fail(400, { success: false, message: 'Signups are closed right now.' })
    }

    const existing = await loadSignupRow(profile.id, signupSeason.id)
    if (!existing) {
      return fail(404, { success: false, message: 'You do not have a signup to withdraw.' })
    }
    if (existing.status === 'approved') {
      return fail(409, {
        success: false,
        message: 'Approved signups cannot be withdrawn. Contact an admin.',
      })
    }

    const { error: deleteError } = await supabaseAdmin
      .from('player_signups')
      .delete()
      .eq('profile_id', profile.id)
      .eq('season_id', signupSeason.id)

    if (deleteError) {
      console.error('Failed to withdraw signup:', deleteError)
      return fail(500, { success: false, message: 'Failed to withdraw your signup. Try again.' })
    }

    return { success: true, message: 'Signup withdrawn.' }
  },
}
