/**
 * Allowed range for the combined signup score of a team's starting five. Fixed
 * in code: change it here, not in the database. Subs do not count.
 *
 * Signup scores are 0.75 × rank + 0.25 × performance on a 1–25 scale (see
 * `#lib/signups/formula`). The average Season 5 Ascendant 2 scores about 19.7,
 * so five of them make about 99: the ceiling. The 80 strongest would make
 * starting fives of about 105, so every team starts some lower-rated players.
 * The floor, about the league's average five (94.2), keeps any team from being
 * left hopeless. The players who don't start form a sub pool.
 */
export const TEAM_MIN_TOTAL = 94
export const TEAM_MAX_TOTAL = 99

/**
 * Players whose performance score (the 25% part of the rating; see
 * `#lib/signups/formula`) is this or more count toward `TEAM_MAX_HIGH_TOTAL`,
 * as does anyone who peaked Immortal 2 or higher. 21 is about what the
 * average Immortal 2 posts (21.4 in Season 5), so it catches players
 * performing well above Immortal 1, whatever their rank. An Immortal 1 peak on its own does not count.
 */
export const HIGH_SCORE_THRESHOLD = 21

/**
 * Highest combined signup score of the counted players on the field (see
 * `highCapReason`). Two always fit; it decides who can field three
 * counted players, and four never fit. At 63 three of the cheaper counted
 * players can start together (cheapest Season 5 triple 60.79), but no triple
 * fits once one of them peaked Immortal 3 or Radiant (cheapest 63.22). Re-check
 * that gap when scores or weights change.
 */
export const TEAM_MAX_HIGH_TOTAL = 63

/** Why a player counts toward `TEAM_MAX_HIGH_TOTAL`. */
export type HighCapReason = 'peak' | 'performance' | 'manual'

/** Most players who peaked Immortal 1 or higher a team may have on the field at once. */
export const MAX_IMMORTAL_PLAYERS = 3

/** Peaked Immortal 1 or higher since V26 Act 1: limited to `MAX_IMMORTAL_PLAYERS` on the field. */
export function isImmortalPeak(peakRank: string | null | undefined): boolean {
  return !!peakRank && (peakRank.startsWith('Immortal') || peakRank === 'Radiant')
}

/**
 * Why a player counts toward `TEAM_MAX_HIGH_TOTAL`, or null when they don't:
 * 'peak' for peaking Immortal 2 or higher since V26 Act 1, 'performance' for a
 * performance score of `HIGH_SCORE_THRESHOLD` or more without that peak.
 *
 * An admin's `override` wins: false never counts, and true always does, as
 * 'manual' when neither rule already applies. It does not touch the separate
 * `MAX_IMMORTAL_PLAYERS` limit, which goes by peak alone.
 */
export function highCapReason(
  peakRank: string | null | undefined,
  performanceScore: number | null | undefined,
  override?: boolean | null
): HighCapReason | null {
  if (override === false) return null
  if (isImmortalPeak(peakRank) && peakRank !== 'Immortal 1') return 'peak'
  // 21 and over, compared in hundredths like the stored scores.
  if (
    performanceScore != null &&
    Math.round(performanceScore * 100) >= HIGH_SCORE_THRESHOLD * 100
  ) {
    return 'performance'
  }
  return override ? 'manual' : null
}

export const MIN_TEAM_PLAYERS = 5
export const MAX_TEAM_PLAYERS = 8

/** The limits a five on the field is held to. Sent by the server, as they go public with the calculator. */
export type TeamLimits = {
  minTotal: number
  maxTotal: number
  maxHighTotal: number
  maxImmortals: number
}

export type LineupPlayer = {
  rating: number
  /** Counts toward `maxHighTotal` (see `highCapReason`). */
  high: boolean
  /** Counts toward `maxImmortals` (see `isImmortalPeak`). */
  immortal: boolean
}

/**
 * A lineup's totals, and each limit it breaks with the exact numbers. Fewer
 * than five can't be under the minimum yet; the other limits always apply.
 */
export function checkLineup(players: LineupPlayer[], limits: TeamLimits) {
  // In hundredths, like the stored scores, so float noise never breaks a limit.
  const sum = (list: LineupPlayer[]) =>
    Math.round(list.reduce((total, p) => total + p.rating, 0) * 100) / 100
  const total = sum(players)
  const highTotal = sum(players.filter((p) => p.high))
  const immortals = players.filter((p) => p.immortal).length
  const { minTotal, maxTotal, maxHighTotal, maxImmortals } = limits

  /** `heading` names the limit, for when it is the only one broken. */
  const problems: { heading: string; text: string }[] = []
  if (immortals > maxImmortals) {
    problems.push({
      heading: 'Too many Immortals.',
      text: `${immortals} players peaked Immortal; no more than ${maxImmortals} can play at once.`,
    })
  }
  if (total > maxTotal) {
    problems.push({
      heading: 'Over the cap.',
      text: `Total rating ${total.toFixed(2)} is over ${maxTotal} by ${(total - maxTotal).toFixed(2)}.`,
    })
  }
  if (players.length >= MIN_TEAM_PLAYERS && total < minTotal) {
    problems.push({
      heading: 'Under the minimum.',
      text: `Total rating ${total.toFixed(2)} is ${(minTotal - total).toFixed(2)} short of the ${minTotal} minimum.`,
    })
  }
  if (highTotal > maxHighTotal) {
    problems.push({
      heading: 'Over the Immortal-level limit.',
      text: `Players who count toward it total ${highTotal.toFixed(2)}, over the ${maxHighTotal} limit by ${(highTotal - maxHighTotal).toFixed(2)}.`,
    })
  }
  return { total, highTotal, immortals, problems }
}

export const TEAM_BALANCE_RANKS = [
  { name: 'Iron 1', value: 1 },
  { name: 'Iron 2', value: 2 },
  { name: 'Iron 3', value: 3 },
  { name: 'Bronze 1', value: 4 },
  { name: 'Bronze 2', value: 5 },
  { name: 'Bronze 3', value: 6 },
  { name: 'Silver 1', value: 7 },
  { name: 'Silver 2', value: 8 },
  { name: 'Silver 3', value: 9 },
  { name: 'Gold 1', value: 10 },
  { name: 'Gold 2', value: 11 },
  { name: 'Gold 3', value: 12 },
  { name: 'Platinum 1', value: 13 },
  { name: 'Platinum 2', value: 14 },
  { name: 'Platinum 3', value: 15 },
  { name: 'Diamond 1', value: 16 },
  { name: 'Diamond 2', value: 17 },
  { name: 'Diamond 3', value: 18 },
  { name: 'Ascendant 1', value: 19 },
  { name: 'Ascendant 2', value: 20 },
  { name: 'Ascendant 3', value: 21 },
  { name: 'Immortal 1', value: 23 },
  { name: 'Immortal 2', value: 24 },
  { name: 'Immortal 3', value: 25 },
  { name: 'Radiant', value: 30 },
] as const

export type TeamBalanceRankName = (typeof TEAM_BALANCE_RANKS)[number]['name']

export function getRankValue(rankName: string): number {
  return TEAM_BALANCE_RANKS.find((r) => r.name === rankName)?.value ?? 0
}

export function computeTopFiveAverage(rankNames: string[]): number {
  const values = rankNames
    .map((name) => getRankValue(name))
    .sort((a, b) => b - a)
    .slice(0, MIN_TEAM_PLAYERS)

  if (values.length < MIN_TEAM_PLAYERS) return Infinity
  const total = values.reduce((sum, value) => sum + value, 0)
  return total / MIN_TEAM_PLAYERS
}

/** "Immortal 3" → "Imm 3", for tight tags. */
export function shortRank(rank: string): string {
  return rank.replace(/^Immortal\b/, 'Imm')
}

/**
 * The short tag the calculator and the approved-players list show for the
 * limits a player counts toward. `high` marks the Immortal-level limit; an
 * Immortal 1 peak alone only counts toward the most Immortals on the field.
 */
export function capTagText(
  peakRank: string | null | undefined,
  highReason: HighCapReason | null
): { text: string; high: boolean } | null {
  const peak = isImmortalPeak(peakRank) ? shortRank(peakRank!) : null
  if (highReason === 'peak') return { text: `${peak ?? 'Imm 2+'} peak`, high: true }
  if (highReason === 'performance') {
    return {
      text: peak ? `${peak} peak · ${HIGH_SCORE_THRESHOLD}+` : `${HIGH_SCORE_THRESHOLD}+ perf`,
      high: true,
    }
  }
  if (highReason === 'manual') {
    return { text: peak ? `${peak} peak · Imm-level` : 'Imm-level', high: true }
  }
  return peak ? { text: `${peak} peak`, high: false } : null
}
