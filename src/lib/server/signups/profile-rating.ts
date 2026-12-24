import { publicDataCache } from '#lib/server/cache.ts'
import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'
import {
  loadApprovedSignupRatings,
  type SignupRatingRow,
} from '#lib/server/signups/ratings-list.ts'
import type { HighCapReason } from '#lib/team-balance.ts'

/** A player's rating for the season taking signups, as their profile shows it. */
export type ProfileSeasonRating = {
  seasonName: string
  score: number
  /** 1-based place among the season's approved players, highest first. */
  place: number
  of: number
  highReason: HighCapReason | null
}

/**
 * The player's rating for the signup season, with the same visibility as the
 * signup page's public list: only approved signups, and only once any are
 * approved. Null when there is nothing public to show.
 */
export async function loadProfileSeasonRating(
  profileId: string
): Promise<ProfileSeasonRating | null> {
  try {
    const season = await loadSignupSeason()
    // Ratings stay private until they freeze, when the team calculator opens.
    if (!season || !isCalculatorOpen(season)) return null
    // Every profile view reads the same list; share it for a minute.
    const rows = (await publicDataCache.wrap(`signup-ratings:${season.id}`, () =>
      loadApprovedSignupRatings(season.id)
    )) as SignupRatingRow[]
    const scored = rows.filter((r) => r.score != null)
    const index = scored.findIndex((r) => r.profileId === profileId)
    if (index < 0) return null
    const row = scored[index]!
    return {
      seasonName: season.name,
      score: row.score!,
      place: index + 1,
      of: scored.length,
      highReason: row.highReason,
    }
  } catch (err) {
    console.error('Failed to load profile season rating:', err)
    return null
  }
}
