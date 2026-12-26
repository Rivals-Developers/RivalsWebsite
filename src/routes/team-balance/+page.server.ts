import { cacheForNonAdmins } from '#lib/server/cache.ts'
import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { effectiveValue } from '#lib/server/signups/index.ts'
import { loadScoringContext } from '#lib/server/signups/performance.ts'
import { computePlayerScore } from '#lib/signups/formula.ts'
import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import {
  TEAM_MIN_TOTAL,
  TEAM_MAX_TOTAL,
  TEAM_MAX_HIGH_TOTAL,
  HIGH_SCORE_THRESHOLD,
  highCapReason,
  isImmortalPeak,
  MAX_IMMORTAL_PLAYERS,
} from '#lib/team-balance.ts'

/**
 * Players with an approved signup carry a rating from the signup formula.
 * The calculator uses that value in place of the flat rank lookup.
 *
 * Rosters are built for the season taking signups, which may be the next
 * event rather than the active one.
 *
 * Admins also get pending signups, flagged `isPending`, so they can try
 * rosters before approving everyone. Players never receive them.
 */
const TEAM_BALANCE_SIGNUP_COLUMNS =
  'profile_id, status, current_rank, peak_rank, computed_value, manual_adjustment, manual_value_override, high_cap_override'

export const load = async ({ locals }: { locals: App.Locals }) => {
  await requireNavPage(locals, 'team-balance')
  return cacheForNonAdmins(locals.user, 'team-balance', () => loadTeamBalance(locals))
}

async function loadTeamBalance(locals: App.Locals) {
  const season = await loadSignupSeason()
  const teamCap = {
    minTotal: TEAM_MIN_TOTAL,
    maxTotal: TEAM_MAX_TOTAL,
    maxHighTotal: TEAM_MAX_HIGH_TOTAL,
    highThreshold: HIGH_SCORE_THRESHOLD,
    maxImmortals: MAX_IMMORTAL_PLAYERS,
  }

  // The caps go public with the calculator, at the season's calculator_opens_at
  // (players get a 404 before then anyway). Admins always see them.
  const isAdmin = locals.user?.role === 'admin'
  const cap = isAdmin || isCalculatorOpen(season) ? teamCap : null

  if (!season) return { season: null, cap, ratedPlayers: [] }

  const { data: signups, error: signupsError } = await supabaseAdmin
    .from('player_signups')
    .select(TEAM_BALANCE_SIGNUP_COLUMNS)
    .in('status', isAdmin ? ['approved', 'pending'] : ['approved'])
    .eq('season_id', season.id)

  if (signupsError) {
    // The table may not exist yet if migrations have not been applied.
    console.error('Failed to load rated players:', signupsError)
    locals.skipEdgeCache = true
    return { season, cap, ratedPlayers: [] }
  }

  const rows = signups ?? []
  if (rows.length === 0) return { season, cap, ratedPlayers: [] }

  const directory = await loadPlayerDirectory(rows.map((r) => r.profile_id)).catch((err) => {
    console.error('Failed to load player directory for calculator:', err)
    return new Map()
  })
  const scoring = await loadScoringContext(season.id, { directory })

  const ratedPlayers = rows
    .map((row) => {
      const entry = directory.get(row.profile_id)
      const value = effectiveValue(row)
      const { performanceScore } = computePlayerScore({
        currentRank: row.current_rank,
        peakRank: row.peak_rank,
        performance: scoring.performance.get(row.profile_id) ?? null,
        scale: scoring.scale,
      })
      const riotId = entry?.riot_name
        ? entry.riot_tag
          ? `${entry.riot_name}#${entry.riot_tag}`
          : entry.riot_name
        : null
      return {
        profileId: row.profile_id,
        name: entry?.display_name ?? riotId ?? 'Player',
        riotId,
        /** Every approved Riot ID, so a player can be found by an alt or old name. */
        riotIds: (entry?.riot_ids ?? []) as string[],
        rank: row.current_rank ?? null,
        /** Peak since V26 Act 1; shown on the tag for Immortal peaks. */
        peakRank: row.peak_rank ?? null,
        value,
        /** Peaked Immortal 1+: limited to `maxImmortals` on the field. */
        immortal: isImmortalPeak(row.peak_rank),
        /** Why they count toward the high cap: Immortal 2+ peak, performance of the threshold or more, or an admin's call. */
        highReason: highCapReason(row.peak_rank, performanceScore, row.high_cap_override),
        /** Shown beside a performance reason; sent only with the caps, which carry the threshold. */
        performanceScore:
          cap && performanceScore != null ? Math.round(performanceScore * 100) / 100 : null,
        isManual: row.manual_value_override != null || Number(row.manual_adjustment ?? 0) !== 0,
        isPending: row.status === 'pending',
      }
    })
    // A signup without a rating cannot help the calculator.
    .filter((p): p is typeof p & { value: number } => p.value != null)
    .sort((a, b) => a.name.localeCompare(b.name))

  return { season, cap, ratedPlayers }
}
