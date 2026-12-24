import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'
import { resolveSeasonSchedule, type SeasonSchedule } from '#lib/seasons/schedule.ts'
import {
  HIGH_SCORE_THRESHOLD,
  MAX_IMMORTAL_PLAYERS,
  TEAM_MAX_HIGH_TOTAL,
  TEAM_MAX_TOTAL,
  TEAM_MIN_TOTAL,
} from '#lib/team-balance.ts'

/** What a player needs to know about a season that hasn't finished: dates, how to join, the cap. */
export type SeasonGuide = {
  /** This season is the one taking signups. */
  signupsOpen: boolean
  /** When the team calculator opens and ratings are released; null when not set. */
  calculatorOpensAt: string | null
  calculatorOpen: boolean
  approvedPlayers: number
  schedule: SeasonSchedule
  /** Null until the calculator opens: the cap is announced with it. */
  cap: {
    minTotal: number
    maxTotal: number
    maxHighTotal: number
    highThreshold: number
    maxImmortals: number
  } | null
}

type GuideSeason = {
  id: string
  kind?: string | null
  ends_on: string | null
  calculator_opens_at?: string | null
  metadata: unknown
}

/**
 * The guide for a Rivals season that hasn't ended, or null for a finished or
 * external one. Admins see the cap before it is announced.
 */
export async function loadSeasonGuide(
  season: GuideSeason,
  { isAdmin }: { isAdmin: boolean }
): Promise<SeasonGuide | null> {
  if (season.kind === 'external') return null
  const today = new Date().toISOString().slice(0, 10)
  if (season.ends_on && season.ends_on < today) return null

  const [signupSeason, { count }] = await Promise.all([
    loadSignupSeason(),
    supabaseAdmin
      .from('player_signups')
      .select('id', { count: 'exact', head: true })
      .eq('season_id', season.id)
      .eq('status', 'approved'),
  ])

  const calculatorOpensAt = season.calculator_opens_at ?? null
  const calculatorOpen = isCalculatorOpen({
    id: season.id,
    code: '',
    name: '',
    calculator_opens_at: calculatorOpensAt,
  })

  return {
    signupsOpen: signupSeason?.id === season.id,
    calculatorOpensAt,
    calculatorOpen,
    approvedPlayers: count ?? 0,
    schedule: resolveSeasonSchedule(season.metadata as Record<string, unknown> | null),
    cap:
      calculatorOpen || isAdmin
        ? {
            minTotal: TEAM_MIN_TOTAL,
            maxTotal: TEAM_MAX_TOTAL,
            maxHighTotal: TEAM_MAX_HIGH_TOTAL,
            highThreshold: HIGH_SCORE_THRESHOLD,
            maxImmortals: MAX_IMMORTAL_PLAYERS,
          }
        : null,
  }
}
