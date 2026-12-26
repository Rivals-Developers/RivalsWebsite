import { publicDataCache } from '#lib/server/cache.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { effectiveValue } from '#lib/server/signups/index.ts'
import { loadScoringContext } from '#lib/server/signups/performance.ts'
import { computePlayerScore } from '#lib/signups/formula.ts'
import { highCapReason, isImmortalPeak, type HighCapReason } from '#lib/team-balance.ts'
import { isCalculatorOpen, type SignupSeason } from '#lib/server/signups/season.ts'

export type SignupRatingRow = {
  profileId: string
  riotId: string | null
  discord: string | null
  /** Final score: formula plus adjustment, or the manual override. */
  score: number | null
  /**
   * Why they count toward the team's Immortal-level limit (see
   * `highCapReason`), or null. Only who counts is shown, never the numbers.
   */
  highReason: HighCapReason | null
  /** Their peak when it is Immortal 1 or higher (the most-Immortals limit), else null. */
  immortalPeak: string | null
}

export type SignupRatingsList = {
  rows: SignupRatingRow[]
  /** True when only admins get the list: nobody approved yet, or ratings not released. */
  preview: boolean
  /** When ratings go public (the calculator open time); null when not set. */
  releaseAt: string | null
}

/**
 * The season's approved players' ratings, replacing the admin CSV export.
 * Public once ratings are released (they freeze when the team calculator
 * opens) and at least one signup is approved; before that, only admins see
 * the section, and players are never sent the numbers.
 */
export async function loadSignupRatings(
  season: SignupSeason,
  { isAdmin }: { isAdmin: boolean }
): Promise<SignupRatingsList | null> {
  const released = isCalculatorOpen(season)
  const releaseAt = season.calculator_opens_at
  if (!released && !isAdmin) return null
  const approved = await loadApprovedRows(season.id)
  if (released && approved.length > 0) return { rows: approved, preview: false, releaseAt }
  return isAdmin ? { rows: approved, preview: true, releaseAt } : null
}

const SIGNUP_RATING_COLUMNS =
  'profile_id, discord_handle, current_rank, peak_rank, computed_value, manual_adjustment, manual_value_override, high_cap_override'

async function loadApprovedRows(seasonId: string): Promise<SignupRatingRow[]> {
  try {
    return (await publicDataCache.wrap(`signup-ratings:${seasonId}`, () =>
      loadApprovedSignupRatings(seasonId)
    )) as SignupRatingRow[]
  } catch (err) {
    console.error('Failed to load signup ratings:', err)
    return []
  }
}

/**
 * A season's approved players and their ratings, highest first. Throws when
 * the signups can't be read, so a failed read is never mistaken for an empty list.
 */
export async function loadApprovedSignupRatings(seasonId: string): Promise<SignupRatingRow[]> {
  const { data, error } = await supabaseAdmin
    .from('player_signups')
    .select(SIGNUP_RATING_COLUMNS)
    .eq('season_id', seasonId)
    .eq('status', 'approved')
  if (error) throw new Error(`player_signups lookup failed: ${error.message}`)
  if (!data?.length) return []

  const directory = await loadPlayerDirectory(data.map((s) => s.profile_id))
  const scoring = await loadScoringContext(seasonId, { directory })
  const rows: SignupRatingRow[] = data.map((signup) => {
    const player = directory.get(signup.profile_id)
    const name = player?.riot_name?.trim()
    const tag = player?.riot_tag?.trim()
    return {
      profileId: signup.profile_id,
      riotId: name ? (tag ? `${name}#${tag}` : name) : null,
      discord: signup.discord_handle || player?.discord_username || null,
      score: effectiveValue(signup),
      immortalPeak: isImmortalPeak(signup.peak_rank) ? signup.peak_rank : null,
      highReason: highCapReason(
        signup.peak_rank,
        computePlayerScore({
          currentRank: signup.current_rank,
          peakRank: signup.peak_rank,
          performance: scoring.performance.get(signup.profile_id) ?? null,
          scale: scoring.scale,
        }).performanceScore,
        signup.high_cap_override
      ),
    }
  })

  // Highest first; unscored players last, then by name.
  return rows.sort(
    (a, b) =>
      (b.score ?? -Infinity) - (a.score ?? -Infinity) ||
      (a.riotId ?? '').localeCompare(b.riotId ?? '')
  )
}
