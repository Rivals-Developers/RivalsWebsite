/**
 * Standings arithmetic, kept free of the database so it can be tested.
 *
 * Points (see the rulebook's Points System):
 * - Rivals seasons: 1 per in-group series win, 1 per out-of-group series win,
 *   1.5 for an out-of-group win over a team in its group's top 4 at the start
 *   of that week. Half points are kept, but teams rank on whole points.
 * - External tournaments: 3 per series win, nothing for a loss.
 *
 * Ties fall to head-to-head, then series W–L, then map differential, then round
 * differential, then Buchholz (the points of the opponents a team has played).
 * Anything subtler (an admin ruling) is what `rank_override` is for.
 */

export const POINTS_PER_SERIES_WIN = 3
/** Rivals seasons: a series win, in or out of group. */
export const RIVALS_POINTS_PER_WIN = 1
/** Rivals seasons: an out-of-group win over a top-4 team of its group. */
export const OOG_TOP_FOUR_POINTS = 1.5
/** Places in a group that count as "top 4" for the out-of-group bonus. */
export const TOP_FOUR = 4

/**
 * Which `matches.stage` values count toward the standings. Unfiled matches
 * (null) count: most regular-season results are imported before anyone sets a
 * stage, and leaving them out silently undercounts. Kickoff, play-ins and
 * playoffs are separate events with their own brackets.
 */
export const STANDINGS_STAGES: ReadonlyArray<string | null> = ['regular', null]

/**
 * Out-of-group games (`matches.metadata.out_of_group`) count for points and
 * their own W–L only: not the series record, maps, rounds, head-to-head or
 * Buchholz.
 */
export function isOutOfGroup(metadata: Record<string, unknown> | null | undefined): boolean {
  return metadata?.out_of_group === true
}

export type StandingsMatch = {
  id: string
  stage: string | null
  /** When it was played. Decides the week an out-of-group bonus is judged in. */
  at?: string | null
  team_a_id: string
  team_b_id: string
  team_a_score: number | null
  team_b_score: number | null
  winner_team_id: string | null
  /** Points and its own W–L only; see `isOutOfGroup`. */
  out_of_group?: boolean
  maps: Array<{
    team_a_rounds: number | null
    team_b_rounds: number | null
    is_voided?: boolean | null
  }>
}

export type StandingsLine = {
  /** In-group series only, like every count below up to `round_diff`. */
  matches_played: number
  wins: number
  losses: number
  map_wins: number
  map_losses: number
  round_wins: number
  round_losses: number
  round_diff: number
  /** Out-of-group series won and lost. */
  oog_wins: number
  oog_losses: number
  /** Points from out-of-group wins (1 or 1.5 each). */
  oog_points: number
  /** Total points, half points included. Teams rank on the whole part. */
  points: number
  /** Points of every in-group opponent played, once per series. */
  buchholz: number
}

export type StandingsAdjustment = {
  team_id: string
  wins: number
  losses: number
  map_wins: number
  map_losses: number
  round_diff: number
  points: number
  rank_override: number | null
  note?: string | null
}

export type ComputedStandingsRow = StandingsLine & {
  team_id: string
  rank: number
  /** Straight from the matches, before any correction. */
  auto: StandingsLine
  adjustment: StandingsAdjustment | null
}

function emptyLine(): StandingsLine {
  return {
    matches_played: 0,
    wins: 0,
    losses: 0,
    map_wins: 0,
    map_losses: 0,
    round_wins: 0,
    round_losses: 0,
    round_diff: 0,
    oog_wins: 0,
    oog_losses: 0,
    oog_points: 0,
    points: 0,
    buchholz: 0,
  }
}

function num(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function countsTowardStandings(stage: string | null | undefined): boolean {
  return STANDINGS_STAGES.includes(stage ?? null)
}

/** The points teams are ranked on: half points never count until they add up. */
export function rankingPoints(points: number): number {
  return Math.floor(points + 1e-9)
}

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** Monday 00:00 UTC of the week holding `ms`. */
export function weekStart(ms: number): number {
  const d = new Date(ms)
  const day = (d.getUTCDay() + 6) % 7
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)
}

function playedAt(match: StandingsMatch): number {
  return match.at ? Date.parse(match.at) : NaN
}

function loserOf(match: StandingsMatch): string | null {
  if (match.winner_team_id === match.team_a_id) return match.team_b_id
  if (match.winner_team_id === match.team_b_id) return match.team_a_id
  return null
}

export type ScoringOptions = {
  /** External tournaments: POINTS_PER_SERIES_WIN per series win. */
  awardPoints: boolean
}

/**
 * Each team's line from the matches alone. `topFourWins` holds the
 * out-of-group matches whose winner beat a top-4 team (see `topFourWins`).
 */
export function tallyMatches(
  matches: StandingsMatch[],
  { awardPoints }: ScoringOptions = { awardPoints: true },
  topFourWins: ReadonlySet<string> = new Set()
): Map<string, StandingsLine> {
  const lines = new Map<string, StandingsLine>()
  const lineFor = (teamId: string) => {
    let line = lines.get(teamId)
    if (!line) {
      line = emptyLine()
      lines.set(teamId, line)
    }
    return line
  }

  for (const match of matches) {
    if (!countsTowardStandings(match.stage)) continue
    const a = lineFor(match.team_a_id)
    const b = lineFor(match.team_b_id)
    const loser = loserOf(match)

    if (match.out_of_group) {
      if (!loser) continue
      const winner = lines.get(match.winner_team_id!)!
      winner.oog_wins += 1
      winner.oog_points += topFourWins.has(match.id) ? OOG_TOP_FOUR_POINTS : RIVALS_POINTS_PER_WIN
      lines.get(loser)!.oog_losses += 1
      continue
    }

    a.matches_played += 1
    b.matches_played += 1
    if (loser) {
      lines.get(match.winner_team_id!)!.wins += 1
      lines.get(loser)!.losses += 1
    }

    // The series score is the map count, and is the only thing a forfeit has.
    const aMaps = num(match.team_a_score)
    const bMaps = num(match.team_b_score)
    a.map_wins += aMaps
    a.map_losses += bMaps
    b.map_wins += bMaps
    b.map_losses += aMaps

    for (const map of match.maps) {
      if (map.is_voided) continue
      const aRounds = num(map.team_a_rounds)
      const bRounds = num(map.team_b_rounds)
      a.round_wins += aRounds
      a.round_losses += bRounds
      b.round_wins += bRounds
      b.round_losses += aRounds
    }
  }

  for (const line of lines.values()) {
    line.round_diff = line.round_wins - line.round_losses
    line.points =
      line.wins * (awardPoints ? POINTS_PER_SERIES_WIN : RIVALS_POINTS_PER_WIN) + line.oog_points
  }
  return lines
}

function applyAdjustment(
  auto: StandingsLine,
  adj: StandingsAdjustment | null,
  { awardPoints }: ScoringOptions
): StandingsLine {
  if (!adj) return { ...auto }
  const wins = auto.wins + adj.wins
  const losses = auto.losses + adj.losses
  return {
    ...auto,
    wins,
    losses,
    // Adjusted series still have to add up, or the "played" column disagrees
    // with the W-L next to it.
    matches_played: auto.matches_played + adj.wins + adj.losses,
    map_wins: auto.map_wins + adj.map_wins,
    map_losses: auto.map_losses + adj.map_losses,
    round_diff: auto.round_diff + adj.round_diff,
    points:
      auto.points +
      adj.wins * (awardPoints ? POINTS_PER_SERIES_WIN : RIVALS_POINTS_PER_WIN) +
      adj.points,
  }
}

type Entry = {
  team: { id: string; name: string; group?: string | null }
  name: string
  auto: StandingsLine
  adjustment: StandingsAdjustment | null
  line: StandingsLine
}

/** Everything after head-to-head: series W–L, maps, rounds, Buchholz, name. */
function compareAfterHeadToHead(a: Entry, b: Entry): number {
  return (
    b.line.wins - a.line.wins ||
    a.line.losses - b.line.losses ||
    b.line.map_wins - b.line.map_losses - (a.line.map_wins - a.line.map_losses) ||
    b.line.round_diff - a.line.round_diff ||
    b.line.buchholz - a.line.buchholz ||
    a.name.localeCompare(b.name)
  )
}

/**
 * Sort one group: whole points first; teams level on them are separated by
 * head-to-head — series won against each other, among only the tied teams, in
 * group — and then by `compareAfterHeadToHead`.
 */
function sortGroup(entries: Entry[], inGroup: StandingsMatch[]): Entry[] {
  const byPoints = [...entries].sort(
    (a, b) => rankingPoints(b.line.points) - rankingPoints(a.line.points)
  )
  const sorted: Entry[] = []
  for (let i = 0; i < byPoints.length;) {
    const level = rankingPoints(byPoints[i].line.points)
    let j = i
    while (j < byPoints.length && rankingPoints(byPoints[j].line.points) === level) j += 1
    const tied = byPoints.slice(i, j)
    const ids = new Set(tied.map((e) => e.team.id))
    const h2h = new Map<string, number>()
    for (const m of inGroup) {
      if (!ids.has(m.team_a_id) || !ids.has(m.team_b_id) || !loserOf(m)) continue
      h2h.set(m.winner_team_id!, (h2h.get(m.winner_team_id!) ?? 0) + 1)
    }
    tied.sort(
      (a, b) =>
        (h2h.get(b.team.id) ?? 0) - (h2h.get(a.team.id) ?? 0) || compareAfterHeadToHead(a, b)
    )
    sorted.push(...tied)
    i = j
  }
  return sorted
}

/** The table from the matches, with a known set of top-4 out-of-group wins. */
function buildTable(
  teams: Array<{ id: string; name: string; group?: string | null }>,
  matches: StandingsMatch[],
  adjustments: StandingsAdjustment[],
  scoring: ScoringOptions,
  topFour: ReadonlySet<string>
): ComputedStandingsRow[] {
  const tallies = tallyMatches(matches, scoring, topFour)
  const adjByTeam = new Map(adjustments.map((adj) => [adj.team_id, adj]))

  const entries: Entry[] = teams.map((team) => {
    const auto = tallies.get(team.id) ?? emptyLine()
    const adjustment = adjByTeam.get(team.id) ?? null
    return {
      team,
      name: team.name,
      auto,
      adjustment,
      line: applyAdjustment(auto, adjustment, scoring),
    }
  })

  // Buchholz: the (final) points of each in-group opponent, once per series.
  const inGroup = matches.filter((m) => countsTowardStandings(m.stage) && !m.out_of_group)
  const pointsOf = new Map(entries.map((e) => [e.team.id, e.line.points]))
  const byId = new Map(entries.map((e) => [e.team.id, e]))
  for (const m of inGroup) {
    const a = byId.get(m.team_a_id)
    const b = byId.get(m.team_b_id)
    if (a) a.line.buchholz += pointsOf.get(m.team_b_id) ?? 0
    if (b) b.line.buchholz += pointsOf.get(m.team_a_id) ?? 0
  }

  const byGroup = new Map<string, Entry[]>()
  for (const team of teams) byGroup.set(team.group ?? '', [])
  for (const entry of entries) byGroup.get(entry.team.group ?? '')!.push(entry)
  return [...byGroup.values()].flatMap((group) => rankTable(sortGroup(group, inGroup)))
}

/**
 * The out-of-group matches whose winner beat a top-4 team: the loser stood in
 * its group's top 4 at the start of the week the match was played. Placement
 * only changes at the end of a week, so each week is judged on the table from
 * every result before it (out-of-group bonuses from earlier weeks included).
 * An undated match, or one against a team no longer in the table, earns the
 * plain win.
 */
export function topFourWins(
  teams: Array<{ id: string; name: string; group?: string | null }>,
  matches: StandingsMatch[],
  scoring: ScoringOptions
): Set<string> {
  const decided = new Set<string>()
  const counted = matches.filter((m) => countsTowardStandings(m.stage))
  const oog = counted.filter((m) => m.out_of_group && loserOf(m) && Number.isFinite(playedAt(m)))
  const weeks = [...new Set(oog.map((m) => weekStart(playedAt(m))))].sort((a, b) => a - b)
  for (const week of weeks) {
    const before = counted.filter((m) => playedAt(m) < week)
    const ranks = new Map(
      buildTable(teams, before, [], scoring, decided).map((r) => [r.team_id, r.rank])
    )
    for (const m of oog) {
      if (weekStart(playedAt(m)) !== week) continue
      const rank = ranks.get(loserOf(m)!)
      if (rank != null && rank <= TOP_FOUR) decided.add(m.id)
    }
  }
  return decided
}

/**
 * The full table: every team in `teams` gets a row, played or not, with
 * corrections applied and ranks assigned. Callers leave disbanded teams out of
 * `teams`; their matches still count for the opponents who played them.
 *
 * Pinned teams take their `rank_override` slot (clamped to the table size;
 * when two pin the same slot the better record keeps it and the other moves
 * down); everyone else fills the remaining slots in sort order.
 *
 * A season split into groups ranks each group on its own (see
 * `#lib/seasons/groups`): ranks restart at 1 in every group, and a pinned rank
 * is a slot in the team's own group. Rows come back group by group, in order of
 * each group's first team in `teams`.
 */
export function computeStandings(
  teams: Array<{ id: string; name: string; group?: string | null }>,
  matches: StandingsMatch[],
  adjustments: StandingsAdjustment[],
  scoring: ScoringOptions = { awardPoints: true }
): ComputedStandingsRow[] {
  return buildTable(teams, matches, adjustments, scoring, topFourWins(teams, matches, scoring))
}

/** Assign ranks 1..n to entries already in sort order, honouring pins. */
function rankTable<
  E extends {
    team: { id: string }
    auto: StandingsLine
    line: StandingsLine
    adjustment: StandingsAdjustment | null
  },
>(entries: E[]): ComputedStandingsRow[] {
  const size = entries.length
  const slots: Array<(typeof entries)[number] | null> = new Array(size).fill(null)
  const pinned = entries.filter((e) => e.adjustment?.rank_override)
  const floating = entries.filter((e) => !e.adjustment?.rank_override)

  for (const entry of pinned) {
    let slot = Math.min(entry.adjustment!.rank_override!, size) - 1
    while (slot < size && slots[slot]) slot += 1
    if (slot >= size) {
      // Every slot from the pin down is taken; settle for the first free one.
      slot = slots.findIndex((s) => s === null)
    }
    slots[slot] = entry
  }
  let next = 0
  for (const entry of floating) {
    while (slots[next]) next += 1
    slots[next] = entry
  }

  return slots.map((entry, index) => ({
    team_id: entry!.team.id,
    rank: index + 1,
    ...entry!.line,
    auto: entry!.auto,
    adjustment: entry!.adjustment,
  }))
}
