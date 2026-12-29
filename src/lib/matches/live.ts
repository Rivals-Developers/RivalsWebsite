type Match = { status: string; scheduled_at: string | null; best_of: number | null }

const HOUR = 3_600_000

/**
 * Underway: flagged live, or started and still within the time a series takes (an hour a
 * map, plus one for a late start). After that an unfinished match is waiting on its result.
 */
export function isMatchLive(match: Match, now: number): boolean {
  if (match.status === 'live') return true
  if (match.status !== 'scheduled' || !match.scheduled_at) return false
  const start = Date.parse(match.scheduled_at)
  return start <= now && now < start + ((match.best_of || 3) + 1) * HOUR
}

/** Not started yet. A match with no date set counts as upcoming. */
export function isMatchUpcoming(match: Match, now: number): boolean {
  if (match.status !== 'scheduled') return false
  return !match.scheduled_at || Date.parse(match.scheduled_at) > now
}
