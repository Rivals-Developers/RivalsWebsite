/**
 * Predictions: points put on the winner of a regular season match.
 *
 * Everyone starts with the same points and gets a few more each league week, so nobody is ever out.
 * All the points on a match form one pool, and those who had the winner share it in proportion to
 * what they put in: the fewer points on a team, the more it pays. Odds move until the match starts.
 *
 * The matchups, and when each one locks, come from `rolling-pickems.ts`. Pure and client-safe;
 * `src/lib/server/predictions.ts` loads and saves.
 */

import { rollingPickProblem, type RollingSlot } from './rolling-pickems.ts'
import { leagueDay } from './central-time.ts'
import { regularSeasonWeek, type SeasonSchedule } from './seasons/schedule.ts'

export const START_POINTS = 1000
export const WEEKLY_POINTS = 100
/**
 * Points the house puts on each team. Without them the first prediction on a match pays 1x, and so
 * does a match everyone agrees on.
 */
export const HOUSE_POINTS = 100

export type Prediction = { slotKey: string; teamId: string; points: number; placedAt: string }

/** Points people put on each side of a matchup, without the house's. */
export type Pool = { a: number; b: number; players: number }

export type Side = 'a' | 'b'

export const EMPTY_POOL: Pool = { a: 0, b: 0, players: 0 }

/** `returned` is the points that came back, the stake included. */
export type Outcome = { result: 'open' | 'won' | 'lost' | 'refunded'; returned: number }

export type Wallet = {
  /** Points free to put on a match. */
  available: number
  /** Points on matches without a result yet. */
  inPlay: number
  /** Both together, which is what the leaderboard ranks. */
  total: number
  won: number
  decided: number
}

export type PredictionBoardEntry = {
  rank: number
  user: { id: string; name: string }
  points: number
  won: number
  decided: number
}

/** The odds on one match, for the places that show it before it is played. */
export type MatchOdds = {
  seasonCode: string
  /** Still taking predictions. */
  open: boolean
  /** By team id, since a match can list its teams the other way round. */
  teams: Record<string, { multiplier: number; share: number }>
  points: number
  players: number
}

export function sideOf(
  slot: Pick<RollingSlot, 'teamAId' | 'teamBId'>,
  teamId: string
): Side | null {
  return teamId === slot.teamAId ? 'a' : teamId === slot.teamBId ? 'b' : null
}

/** Whether a prediction plays at all: on one of the two teams, in time, on a match that counts. */
function isValid(slot: RollingSlot, prediction: Prediction): boolean {
  if (!slot.counts || !sideOf(slot, prediction.teamId)) return false
  return !slot.startAt || Date.parse(prediction.placedAt) < Date.parse(slot.startAt)
}

export function buildPools(slots: RollingSlot[], predictions: Prediction[]): Record<string, Pool> {
  const byKey = new Map(slots.map((s) => [s.key, s]))
  const pools: Record<string, Pool> = {}
  for (const p of predictions) {
    const slot = byKey.get(p.slotKey)
    if (!slot || !isValid(slot, p)) continue
    const pool = (pools[p.slotKey] ??= { ...EMPTY_POOL })
    pool[sideOf(slot, p.teamId)!] += p.points
    pool.players += 1
  }
  return pools
}

/** What each point on this side pays if it wins. */
export function multiplier(pool: Pool, side: Side): number {
  return (pool.a + pool.b + 2 * HOUSE_POINTS) / (pool[side] + HOUSE_POINTS)
}

/** The part of the pool on this side, 0 to 1, with the house's points. */
export function poolShare(pool: Pool, side: Side): number {
  return 1 / multiplier(pool, side)
}

export function formatMultiplier(value: number): string {
  return `${value.toFixed(value < 10 ? 2 : 1)}x`
}

/** The pool with one person's prediction replaced, to show what a new one would pay. */
export function poolWith(
  pool: Pool,
  before: { side: Side; points: number } | null,
  after: { side: Side; points: number } | null
): Pool {
  const next = { ...pool }
  if (before) {
    next[before.side] -= before.points
    next.players -= 1
  }
  if (after) {
    next[after.side] += after.points
    next.players += 1
  }
  return next
}

/** How a prediction stands. A matchup that no longer exists gives the points back. */
export function settle(
  slot: RollingSlot | undefined,
  prediction: Prediction,
  pool: Pool = EMPTY_POOL
): Outcome {
  const refund: Outcome = { result: 'refunded', returned: prediction.points }
  if (!slot || slot.state === 'void') return refund
  if (slot.state !== 'final') return { result: 'open', returned: 0 }
  if (!isValid(slot, prediction)) return refund
  if (prediction.teamId !== slot.winnerId) return { result: 'lost', returned: 0 }
  const side = sideOf(slot, prediction.teamId)!
  return { result: 'won', returned: Math.round(prediction.points * multiplier(pool, side)) }
}

/** The points everyone has been given by now: the start, plus every league week since. */
export function pointsGiven(
  schedule: SeasonSchedule,
  seasonStartsOn: string | null,
  now: number
): number {
  const { startsOn, endsOn } = schedule.stages.regular
  const firstDay = startsOn ?? seasonStartsOn
  if (!firstDay) return START_POINTS
  const today = leagueDay(now)
  // No more weekly points once there is nothing left to predict.
  const day = endsOn && today > endsOn ? endsOn : today
  return START_POINTS + WEEKLY_POINTS * (regularSeasonWeek(firstDay, day, schedule.weekEndDay) - 1)
}

export function walletOf(
  slots: RollingSlot[],
  pools: Record<string, Pool>,
  predictions: Prediction[],
  given: number
): Wallet {
  const byKey = new Map(slots.map((s) => [s.key, s]))
  const wallet: Wallet = { available: given, inPlay: 0, total: 0, won: 0, decided: 0 }
  for (const p of predictions) {
    const { result, returned } = settle(byKey.get(p.slotKey), p, pools[p.slotKey])
    wallet.available += returned - p.points
    if (result === 'open') wallet.inPlay += p.points
    if (result === 'won') wallet.won += 1
    if (result === 'won' || result === 'lost') wallet.decided += 1
  }
  wallet.total = wallet.available + wallet.inPlay
  return wallet
}

/** Why these points can't go on this team, or null if they can. A null team clears the prediction. */
export function predictionProblem(
  slot: RollingSlot | undefined,
  teamId: string | null,
  points: number,
  ownTeamIds: string[],
  /** Free points, with those already on this match counted as free. */
  spendable: number
): string | null {
  if (slot?.kind === 'stage') return 'Predictions are for regular season matches only.'
  const problem = rollingPickProblem(slot, teamId, ownTeamIds)
  if (problem || teamId === null) return problem
  if (!slot!.counts) return 'That match was added too close to its start to take predictions.'
  if (!Number.isInteger(points) || points < 1) return 'Enter a whole number of points.'
  if (points > spendable) {
    return `You have ${Math.max(0, spendable).toLocaleString('en-US')} points to use.`
  }
  return null
}

/** Most points first. Equal points share the rank. */
export function rankPredictions(
  entries: Array<Omit<PredictionBoardEntry, 'rank'>>
): PredictionBoardEntry[] {
  const sorted = [...entries].sort(
    (a, b) =>
      b.points - a.points ||
      a.user.name.localeCompare(b.user.name, undefined, { sensitivity: 'base' })
  )
  let rank = 1
  return sorted.map((entry, i) => {
    if (i > 0 && sorted[i - 1]!.points !== entry.points) rank = i + 1
    return { ...entry, rank }
  })
}
