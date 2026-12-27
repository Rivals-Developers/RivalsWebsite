/**
 * The map a match header shows. While the match is open that is the next map to play, or the
 * last one played if the veto doesn't say what comes next. Once it is over, the last one played.
 */
export function currentMap(match: {
  completed: boolean
  /** Picked maps and the decider, in play order. */
  picks: string[]
  /** Maps with a result, in play order. */
  played: string[]
}): string | null {
  const last = match.played.at(-1) ?? null
  if (match.completed) return last
  const done = match.played.map((name) => name.toLowerCase())
  return match.picks.find((name) => !done.includes(name.toLowerCase())) ?? last
}
