// Server-only, so pages carry the numbers only once the season's calculator is open.
import {
  MAX_IMMORTAL_PLAYERS,
  TEAM_MAX_HIGH_TOTAL,
  TEAM_MAX_TOTAL,
  TEAM_MIN_TOTAL,
  type TeamLimits,
} from '#lib/team-balance.ts'

export const TEAM_LIMITS: TeamLimits = {
  minTotal: TEAM_MIN_TOTAL,
  maxTotal: TEAM_MAX_TOTAL,
  maxHighTotal: TEAM_MAX_HIGH_TOTAL,
  maxImmortals: MAX_IMMORTAL_PLAYERS,
}
