/**
 * The stages between the regular season and playoffs, shaped for `StageBracket.svelte`.
 *
 * Formats, from the rulebook (sections 4.3 to 4.6):
 * - 1-4 Swiss: the four group winners play two rounds. The order they finish in is playoff
 *   seeds 1-4; the two 1-1 teams are split by head-to-head, then round difference.
 * - 5-8 Swiss: the four 2nd places. One win makes playoffs and ends a team's run, so round 2
 *   is only the two round 1 losers. The 0-2 team goes to the Grudge Match.
 * - LCQ: every other team, single elimination. The winner goes to the Grudge Match.
 * - Grudge Match: the 0-2 team against the LCQ winner, best of 5, for playoff seed 8.
 *
 * A match belongs to one of these through its designation ("5-8 Swiss R2", "LCQ Quarterfinal 3",
 * "Grudge Match"); nothing else on a match says so. Pure and client-safe.
 */

import { seasonGroupNames } from './groups.ts'
import { resolveMatchStageKey } from '#lib/stats/sections.ts'
import type { PickemSeed } from '#lib/pickems.ts'

export const STAGE_KEYS = ['swiss-1-4', 'swiss-5-8', 'lcq', 'grudge'] as const
export type StageKey = (typeof STAGE_KEYS)[number]

/** Every bracket the switch can show; the keys are the `?stage=` values. */
export type StageTabKey = StageKey | 'playoffs'

export const STAGE_LABELS: Record<StageTabKey, string> = {
  'swiss-1-4': '1-4 Swiss',
  'swiss-5-8': '5-8 Swiss',
  lcq: 'LCQ',
  grudge: 'Grudge Match',
  playoffs: 'Playoffs',
}

/** Teams that never play the LCQ: the top two of each of the four groups. */
const SWISS_TEAMS = 8

/** A real match, as the brackets read it. */
export type StageMatchInput = {
  id: string
  designation: string | null
  status: string
  teamAId: string
  teamBId: string
  scoreA: number | null
  scoreB: number | null
  winnerId: string | null
  /** When it is or was scheduled; ISO. */
  at: string | null
  forfeit: boolean
  /** Rounds won across the series, for the 1-4 Swiss tiebreak. Null when not recorded. */
  roundsA: number | null
  roundsB: number | null
}

/** One box in a bracket. Without a `matchId` it is a pairing nobody has put on the site yet. */
export type StageSlot = {
  id: string
  matchId: string | null
  label: string
  teamAId: string | null
  teamBId: string | null
  scoreA: number | null
  scoreB: number | null
  winnerId: string | null
  at: string | null
  live: boolean
  forfeit: boolean
}

export type StageRound = {
  name: string
  slots: StageSlot[]
  /** Draw connectors to the next round. Off when the matches' places are only a guess. */
  connected: boolean
}

/** Where a team ends up after the stage. */
export type StageOutcome = { label: string; record: string | null; teamId: string | null }

export type StageBracketData = {
  key: StageKey
  layout: 'swiss' | 'elimination' | 'single'
  /** One line on the format. */
  note: string
  rounds: StageRound[]
  outcomes: StageOutcome[]
}

export type StageDesignation = {
  stage: StageKey
  /** Rounds from the start (1 = first), when the text gives a round number. */
  round: number | null
  /** Rounds from the end (0 = final), when it names one. */
  fromEnd: number | null
  /** The match's place in its round, 1-based. */
  number: number | null
}

/** Read a match designation. Null when it isn't one of these stages. */
export function parseStageDesignation(value: unknown): StageDesignation | null {
  if (typeof value !== 'string') return null
  // En and em dashes read as hyphens.
  let text = value.toLowerCase().replace(/[\u2010-\u2015]/g, '-')

  let stage: StageKey
  if (/swiss/.test(text)) {
    const range = text.match(/\b([15])\s*(?:-|to)\s*([48])\b/)
    if (range?.[1] === '1' && range[2] === '4') stage = 'swiss-1-4'
    else if (range?.[1] === '5' && range[2] === '8') stage = 'swiss-5-8'
    else return null
    text = text.replace(range[0], ' ')
  } else if (/\blcq\b|last[\s-]chance/.test(text)) stage = 'lcq'
  else if (/\bgrudge\b/.test(text)) stage = 'grudge'
  else return null

  // "Bo5" is the length of the series, not a place in the round.
  text = text.replace(/\b(?:bo|best\s*of)\s*\d+\b/g, ' ')

  let round: number | null = null
  let fromEnd: number | null = null
  const take = (pattern: RegExp) => {
    const match = text.match(pattern)
    if (match) text = text.replace(match[0], ' ')
    return match
  }
  const roundOf = take(/\b(?:round\s*of|ro)\s*(\d+)\b|\br(16|32)\b/)
  if (roundOf) {
    const size = Math.log2(Number(roundOf[1] ?? roundOf[2]))
    if (Number.isInteger(size) && size >= 1) fromEnd = size - 1
  } else if (take(/\bquarter[\s-]?finals?\b|\bqfs?(?=\d|\b)/)) fromEnd = 2
  else if (take(/\bsemi[\s-]?finals?\b|\bsfs?(?=\d|\b)/)) fromEnd = 1
  else if (take(/\bfinals?\b/)) fromEnd = 0
  else {
    const numbered = take(/\b(?:round|rd|r)\s*(\d+)/)
    if (numbered) round = Number(numbered[1])
  }

  const number = Number(text.match(/(\d+)\D*$/)?.[1] ?? 0)
  return { stage, round, fromEnd, number: number >= 1 ? number : null }
}

/**
 * Whether a match can be part of the double-elimination bracket. The Swiss, LCQ and Grudge Match
 * count as playoffs too, but two seeds that met in the 1-4 Swiss haven't played their bracket series.
 */
export function isPlayoffBracketMatch(stage: unknown, designation: unknown): boolean {
  return (
    resolveMatchStageKey(stage, designation) === 'playoffs' && !parseStageDesignation(designation)
  )
}

type Parsed = StageMatchInput & { place: StageDesignation }

const timeOf = (at: string | null) => (at ? Date.parse(at) : Number.POSITIVE_INFINITY)

const byTime = (a: StageMatchInput, b: StageMatchInput) => {
  const [ta, tb] = [timeOf(a.at), timeOf(b.at)]
  return ta === tb ? a.id.localeCompare(b.id) : ta - tb
}

const has = (m: { teamAId: string | null; teamBId: string | null }, team: string | null) =>
  team !== null && (m.teamAId === team || m.teamBId === team)

function loserOf(m: Pick<StageSlot, 'teamAId' | 'teamBId' | 'winnerId'> | undefined) {
  if (!m?.winnerId) return null
  return m.winnerId === m.teamAId ? m.teamBId : m.teamAId
}

function emptySlot(
  id: string,
  label: string,
  teamAId: string | null = null,
  teamBId: string | null = null
): StageSlot {
  return {
    id,
    matchId: null,
    label,
    teamAId,
    teamBId,
    scoreA: null,
    scoreB: null,
    winnerId: null,
    at: null,
    live: false,
    forfeit: false,
  }
}

function slotFrom(match: StageMatchInput, id: string, label: string): StageSlot {
  const started = match.status === 'completed' || match.status === 'live'
  return {
    id,
    matchId: match.id,
    label,
    teamAId: match.teamAId,
    teamBId: match.teamBId,
    // Scores default to 0 in the database, so they mean nothing before the start.
    scoreA: started ? match.scoreA : null,
    scoreB: started ? match.scoreB : null,
    winnerId: match.status === 'completed' ? match.winnerId : null,
    at: match.at,
    live: match.status === 'live',
    forfeit: match.forfeit,
  }
}

/**
 * Which round (0-based) each match is in. A match whose designation names no round is one
 * later than the last round either of its teams already played.
 */
function splitRounds(matches: Parsed[], roundCount: number): Parsed[][] {
  const rounds: Parsed[][] = Array.from({ length: roundCount }, () => [])
  for (const match of [...matches].sort(byTime)) {
    const { round, fromEnd } = match.place
    let index = fromEnd !== null ? roundCount - 1 - fromEnd : round !== null ? round - 1 : undefined
    index ??=
      1 + rounds.findLastIndex((r) => r.some((m) => has(m, match.teamAId) || has(m, match.teamBId)))
    rounds[Math.min(Math.max(index, 0), roundCount - 1)]!.push(match)
  }
  return rounds
}

/** Fill `size` places: numbered matches where they say, the rest in the gaps, extras after. */
function fillPlaces(matches: Parsed[], size: number): (Parsed | undefined)[] {
  const places = Array<Parsed | undefined>(size).fill(undefined)
  const rest: Parsed[] = []
  for (const match of matches) {
    const index = (match.place.number ?? 0) - 1
    if (index >= 0 && index < size && !places[index]) places[index] = match
    else rest.push(match)
  }
  for (const match of rest) {
    const gap = places.findIndex((p) => !p)
    if (gap === -1) places.push(match)
    else places[gap] = match
  }
  return places
}

function swissRounds(key: 'swiss-1-4' | 'swiss-5-8', matches: Parsed[]): StageRound[] {
  const [first, second] = splitRounds(matches, 2) as [Parsed[], Parsed[]]
  const opening = fillPlaces(first, 2).map((m, i) => {
    const id = `${key}-r1-${i + 1}`
    return m ? slotFrom(m, id, `Match ${i + 1}`) : emptySlot(id, `Match ${i + 1}`)
  })

  const winners = opening.slice(0, 2).map((s) => s.winnerId)
  const losers = opening.slice(0, 2).map((s) => loserOf(s))
  const isLowPool = (m: Parsed) => losers.some((team) => has(m, team))

  const pair = (record: string, side: string, teams: (string | null)[], own: Parsed[]) => {
    const id = `${key}-r2-${side}`
    const label = `${record} vs ${record}`
    if (own.length === 0) return [emptySlot(id, label, teams[0], teams[1])]
    return own.map((m, i) => slotFrom(m, i ? `${id}-${i + 1}` : id, label))
  }

  const slots =
    key === 'swiss-5-8'
      ? pair('0–1', 'low', losers, second)
      : [
          ...pair(
            '1–0',
            'high',
            winners,
            second.filter((m) => !isLowPool(m))
          ),
          ...pair('0–1', 'low', losers, second.filter(isLowPool)),
        ]

  return [
    { name: 'Round 1', slots: opening, connected: false },
    { name: 'Round 2', slots, connected: false },
  ]
}

type Line = { teamId: string; wins: number; losses: number; roundDiff: number; exact: boolean }

/** Each team's record across a Swiss, in the order they first played. */
function swissRecords(matches: Parsed[]): Line[] {
  const lines = new Map<string, Line>()
  for (const m of [...matches].sort(byTime)) {
    if (m.status !== 'completed' || !m.winnerId) continue
    for (const teamId of [m.teamAId, m.teamBId]) {
      const line = lines.get(teamId) ?? { teamId, wins: 0, losses: 0, roundDiff: 0, exact: true }
      if (m.winnerId === teamId) line.wins += 1
      else line.losses += 1
      if (m.roundsA === null || m.roundsB === null) line.exact = false
      else line.roundDiff += (m.roundsA - m.roundsB) * (teamId === m.teamAId ? 1 : -1)
      lines.set(teamId, line)
    }
  }
  return [...lines.values()]
}

function upperSwissOutcomes(matches: Parsed[]): StageOutcome[] {
  const lines = swissRecords(matches)
  const top = lines.find((l) => l.wins === 2)?.teamId ?? null
  const bottom = lines.find((l) => l.losses === 2)?.teamId ?? null
  const level = lines.filter((l) => l.wins === 1 && l.losses === 1)

  let labels = ['Seed 2', 'Seed 3']
  let middle: (string | null)[] = [level[0]?.teamId ?? null, level[1]?.teamId ?? null]
  const [a, b] = level
  if (a && b) {
    const met = matches.find((m) => m.winnerId && has(m, a.teamId) && has(m, b.teamId))
    const lead = a.exact && b.exact ? a.roundDiff - b.roundDiff : 0
    if (met) {
      middle = [met.winnerId, met.winnerId === a.teamId ? b.teamId : a.teamId]
    } else if (lead !== 0) {
      middle = lead > 0 ? [a.teamId, b.teamId] : [b.teamId, a.teamId]
    } else labels = ['Seed 2–3', 'Seed 2–3']
  } else if (a) labels = ['Seed 2–3', 'Seed 2–3']

  return [
    { label: 'Seed 1', record: '2–0', teamId: top },
    { label: labels[0]!, record: '1–1', teamId: middle[0]! },
    { label: labels[1]!, record: '1–1', teamId: middle[1]! },
    { label: 'Seed 4', record: '0–2', teamId: bottom },
  ]
}

function lowerSwissOutcomes(matches: Parsed[]): StageOutcome[] {
  const lines = swissRecords(matches)
  const straight = lines.filter((l) => l.wins > 0 && l.losses === 0).map((l) => l.teamId)
  const recovered = lines.find((l) => l.wins > 0 && l.losses > 0)?.teamId ?? null
  const out = lines.find((l) => l.losses === 2)?.teamId ?? null
  return [
    { label: 'Playoffs', record: '1–0', teamId: straight[0] ?? null },
    { label: 'Playoffs', record: '1–0', teamId: straight[1] ?? null },
    { label: 'Playoffs', record: '1–1', teamId: recovered },
    { label: 'Grudge Match', record: '0–2', teamId: out },
  ]
}

function roundName(fromEnd: number): string {
  return ['Final', 'Semifinals', 'Quarterfinals'][fromEnd] ?? `Round of ${2 ** (fromEnd + 1)}`
}

/**
 * Work out each match's place in a single-elimination bracket. A place is known from the
 * designation's number, or from a neighbouring round whose place is known: a winner in place
 * p plays next in floor(p / 2). Matches with no known place go in the gaps, and `known` is
 * false for their round.
 */
function placeElimination(rounds: Parsed[][]) {
  const sizeOf = (r: number) => 2 ** (rounds.length - 1 - r)
  const places = rounds.map((_, r) => Array<Parsed | undefined>(sizeOf(r)).fill(undefined))
  const placed = new Set<Parsed>()
  const put = (r: number, index: number, match: Parsed) => {
    if (index < 0 || index >= sizeOf(r) || places[r]![index]) return
    places[r]![index] = match
    placed.add(match)
  }

  rounds.forEach((matches, r) => {
    for (const m of matches) {
      if (m.place.number !== null) put(r, m.place.number - 1, m)
      else if (sizeOf(r) === 1) put(r, 0, m)
    }
  })
  // Forward: the round after a known place.
  for (let r = 1; r < rounds.length; r++) {
    for (const m of rounds[r]!) {
      if (placed.has(m)) continue
      const from = places[r - 1]!.findIndex((p) => p && (has(p, m.teamAId) || has(p, m.teamBId)))
      if (from !== -1) put(r, Math.floor(from / 2), m)
    }
  }
  // Back: the two matches that led to a known place.
  for (let r = rounds.length - 2; r >= 0; r--) {
    for (const m of rounds[r]!) {
      if (placed.has(m)) continue
      const next = places[r + 1]!.findIndex((p) => p && (has(m, p.teamAId) || has(m, p.teamBId)))
      if (next === -1) continue
      const side = has(m, places[r + 1]![next]!.teamAId) ? 0 : 1
      put(r, next * 2 + (places[r]![next * 2 + side] ? 1 - side : side), m)
    }
  }

  return rounds.map((matches, r) => {
    const rest = matches.filter((m) => !placed.has(m))
    const all = places[r]!
    for (const m of rest) {
      const gap = all.findIndex((p) => !p)
      if (gap === -1) all.push(m)
      else all[gap] = m
    }
    return { matches: all, known: rest.length === 0 }
  })
}

function lcqRounds(matches: Parsed[], teamCount: number): StageRound[] {
  const depth = Math.max(1, Math.ceil(Math.log2(Math.max(2, teamCount - SWISS_TEAMS))))
  const placed = placeElimination(splitRounds(matches, depth))
  const rounds: StageRound[] = []
  let previous: StageSlot[] = []

  placed.forEach(({ matches: row, known }, r) => {
    const name = roundName(depth - 1 - r)
    const linked = r > 0 && known && rounds[r - 1]!.connected
    const slots = row.map((m, i) => {
      const id = `lcq-r${r + 1}-${i + 1}`
      const single = ['Final', 'SF', 'QF'][depth - 1 - r] ?? 'Match'
      const label = row.length === 1 ? name : `${single} ${i + 1}`
      const top = linked ? (previous[i * 2]?.winnerId ?? null) : null
      const bottom = linked ? (previous[i * 2 + 1]?.winnerId ?? null) : null
      if (!m) return emptySlot(id, label, top, bottom)
      const slot = slotFrom(m, id, label)
      // Keep each team level with the match it came from.
      const swapped = (top && slot.teamBId === top) || (bottom && slot.teamAId === bottom)
      return swapped
        ? {
            ...slot,
            teamAId: slot.teamBId,
            teamBId: slot.teamAId,
            scoreA: slot.scoreB,
            scoreB: slot.scoreA,
          }
        : slot
    })
    rounds.push({ name, slots, connected: known })
    previous = slots
  })

  // A line needs both of its ends in a known place; the final leads nowhere.
  return rounds.map((round, r) => ({
    ...round,
    connected: round.connected && Boolean(rounds[r + 1]?.connected),
  }))
}

/**
 * The season's stage brackets in the order they are played. Only stages with a match on the
 * site are returned, unless `all` asks for the empty ones too, drawn with TBD teams.
 */
export function buildStageBrackets(
  matches: StageMatchInput[],
  options: {
    /** Teams in the season; everyone outside the two Swiss stages plays the LCQ. */
    teamCount: number
    all?: boolean
  }
): StageBracketData[] {
  const byStage = new Map<StageKey, Parsed[]>()
  if (options.all) for (const key of STAGE_KEYS) byStage.set(key, [])
  for (const match of matches) {
    if (match.status === 'cancelled') continue
    const place = parseStageDesignation(match.designation)
    if (!place) continue
    byStage.set(place.stage, [...(byStage.get(place.stage) ?? []), { ...match, place }])
  }

  const out: StageBracketData[] = []
  const upper = byStage.get('swiss-1-4')
  if (upper) {
    out.push({
      key: 'swiss-1-4',
      layout: 'swiss',
      note: 'Group winners play for playoff seeds 1-4',
      rounds: swissRounds('swiss-1-4', upper),
      outcomes: upperSwissOutcomes(upper),
    })
  }

  const lower = byStage.get('swiss-5-8')
  const lowerOutcomes = lower ? lowerSwissOutcomes(lower) : []
  if (lower) {
    out.push({
      key: 'swiss-5-8',
      layout: 'swiss',
      note: 'One win makes playoffs; 0-2 goes to the Grudge Match',
      rounds: swissRounds('swiss-5-8', lower),
      outcomes: lowerOutcomes,
    })
  }

  const lcq = byStage.get('lcq')
  const lcqWinner = { label: 'Grudge Match', record: null, teamId: null as string | null }
  if (lcq) {
    const rounds = lcqRounds(lcq, options.teamCount)
    lcqWinner.teamId = rounds.at(-1)!.slots[0]!.winnerId
    out.push({
      key: 'lcq',
      layout: 'elimination',
      note: 'Single elimination; the winner goes to the Grudge Match',
      rounds,
      outcomes: [lcqWinner],
    })
  }

  // The pairing is known once both feeders are, even before anyone creates the match.
  const grudge = [...(byStage.get('grudge') ?? [])].sort(byTime)
  const swissTeam = lowerOutcomes.at(-1)?.teamId ?? null
  if (options.all || grudge.length > 0 || (swissTeam && lcqWinner.teamId)) {
    const label = 'Best of 5'
    const slots = grudge.map((m, i) => slotFrom(m, i ? `grudge-${i + 1}` : 'grudge', label))
    if (slots.length === 0) slots.push(emptySlot('grudge', label, swissTeam, lcqWinner.teamId))
    out.push({
      key: 'grudge',
      layout: 'single',
      note: '5-8 Swiss 0-2 team against the LCQ winner for the last playoff spot',
      rounds: [{ name: 'Grudge Match', slots, connected: false }],
      outcomes: [{ label: 'Playoffs, seed 8', record: null, teamId: slots.at(-1)!.winnerId }],
    })
  }
  return out
}

/**
 * Playoff seeds 1-4 as the 1-4 Swiss has settled them so far. A seed still open, or shared by
 * two teams the tiebreaks can't split, is left out.
 */
export function topSeedsFromSwiss(stages: StageBracketData[]): PickemSeed[] {
  const outcomes = stages.find((stage) => stage.key === 'swiss-1-4')?.outcomes ?? []
  return outcomes.flatMap(({ label, teamId }) => {
    const seed = Number(label.match(/^Seed (\d)$/)?.[1])
    return seed && teamId ? [{ seed, teamId }] : []
  })
}

export function stageSlots(stage: Pick<StageBracketData, 'rounds'>): StageSlot[] {
  return stage.rounds.flatMap((round) => round.slots)
}

/** What picking the default tab needs to know about a stage's matches. */
export type StageProgress = {
  key: StageTabKey
  slots: Array<Pick<StageSlot, 'winnerId' | 'at'> & { live?: boolean }>
}

/** A match this long past its start without a result no longer counts as being played. */
const STARTED_HOURS = 12

/**
 * The stage being played now: one with a live match, else the one with the next match, else the
 * first with something left to play, else the last. Stages can overlap (both Swiss and the LCQ
 * share two weeks), so dates decide before order does.
 */
export function currentStage(stages: StageProgress[], now: number): StageTabKey | null {
  const live = stages.find((s) => s.slots.some((slot) => slot.live))
  if (live) return live.key

  let next: { key: StageTabKey; at: number } | null = null
  for (const stage of stages) {
    for (const slot of stage.slots) {
      if (slot.winnerId || !slot.at) continue
      const at = Date.parse(slot.at)
      if (at < now - STARTED_HOURS * 3_600_000) continue
      if (!next || at < next.at) next = { key: stage.key, at }
    }
  }
  if (next) return next.key

  const unfinished = stages.find((s) => s.slots.some((slot) => !slot.winnerId))
  return (unfinished ?? stages.at(-1))?.key ?? null
}

/** Groups in a season whose teams reach playoffs through the Swiss stages and the LCQ. */
const STAGE_GROUPS = 4

export function hasStageBrackets(seasonMetadata: unknown): boolean {
  return seasonGroupNames(seasonMetadata).length === STAGE_GROUPS
}

/** The `?stage=` choice when that stage is on the page, else the default. */
export function chosenStage(
  requested: string | null,
  available: StageTabKey[],
  fallback: StageTabKey | null
): StageTabKey | null {
  return available.find((key) => key === requested) ?? fallback ?? available[0] ?? null
}
