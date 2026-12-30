/**
 * Rolling pick'em: the matches of a season whose teams schedule their own.
 *
 * Regular season matches take points instead of picks (`predictions.ts`). Swiss, LCQ and Grudge
 * Match picks are made on their brackets and score one point each. Both read the slots built here.
 *
 * There is no weekly slate. Every assigned matchup (each team against each team of its sister
 * group) can be picked from the start, and a free schedule match can be picked once it is on the
 * site. Each one locks when it starts, and counts toward the league week it was played in.
 *
 * Pure and client-safe; `src/lib/server/rolling-pickems.ts` loads and saves.
 */

import { leagueDay } from './central-time.ts'
import { GRUDGE_SLOT_KEY } from './grudge-picks.ts'
import type { StageKey } from './seasons/stage-brackets.ts'
import { regularSeasonWeek, type SeasonSchedule } from './seasons/schedule.ts'

const HOUR_MS = 3_600_000
/** A free schedule match scores only when it was on the site this long before it started. */
export const FREE_MATCH_NOTICE_HOURS = 24

/** Two groups whose teams all play each other. */
export type SisterPair = [string, string]

export type RollingFixture = {
  slotKey: string
  groupKey: string
  teamAId: string
  teamBId: string
}

/** A real match, as the pick'em reads it. */
export type RollingMatch = {
  id: string
  status: string
  /** 'regular', another stage, or null when nobody filed it. */
  stage: string | null
  /** The Swiss, LCQ or Grudge Match bracket it belongs to. */
  bracket?: StageKey | null
  outOfGroup: boolean
  noShow: boolean
  teamAId: string
  teamBId: string
  winnerId: string | null
  scheduledAt: string | null
  /** When the first map really started, known once the result is imported. */
  startedAt: string | null
  endedAt: string | null
  createdAt: string
  /** The deleted or cancelled match this one replaced within a day, if any. */
  carriedFrom?: CarriedMatch | null
}

export type CarriedMatch = { matchId: string; createdAt: string; bracket: StageKey | null }

/** `void`: played or called without a result anyone can score. */
export type RollingSlotState = 'open' | 'locked' | 'final' | 'void'

export type RollingSlot = {
  key: string
  kind: 'assigned' | 'free' | 'stage'
  /** The sister groups ("Group A vs Group B"), a stage match's StageKey, or '' for a free one. */
  groupKey: string
  teamAId: string
  teamBId: string
  matchId: string | null
  scheduledAt: string | null
  /** Picks made at or after this don't count. Null while no time is known. */
  startAt: string | null
  state: RollingSlotState
  winnerId: string | null
  /** False for a free schedule match created too close to its start. */
  counts: boolean
  /** League week it was played in, once final. */
  week: number | null
}

export type RollingPayload = {
  picks: Record<string, string>
  pickedAt: Record<string, string>
}

export type RollingScore = { score: number; decided: number }

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN)

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string')
  )
}

export function normalizeRollingPayload(value: unknown): RollingPayload {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return { picks: stringMap(raw.picks), pickedAt: stringMap(raw.picked_at) }
}

/** The usable pairs: two different groups the season lists, each group in one pair at most. */
export function normalizeSisterPairs(value: unknown, groups: string[]): SisterPair[] {
  const used = new Set<string>()
  const pairs: SisterPair[] = []
  for (const entry of Array.isArray(value) ? value : []) {
    if (!Array.isArray(entry)) continue
    const [a, b] = entry as unknown[]
    if (typeof a !== 'string' || typeof b !== 'string' || a === b) continue
    if (!groups.includes(a) || !groups.includes(b) || used.has(a) || used.has(b)) continue
    used.add(a).add(b)
    pairs.push([a, b])
  }
  return pairs
}

/** The pairs as saved on the event, which only ever holds normalized ones. */
export function savedSisterPairs(rolling: unknown): SisterPair[] {
  const sisters = (rolling as { sisters?: unknown } | null)?.sisters
  return Array.isArray(sisters) ? (sisters as SisterPair[]) : []
}

/** The same two teams always get the same key, so saving the setup again keeps every pick. */
export function fixtureKey(teamAId: string, teamBId: string): string {
  return `rs_${[teamAId, teamBId].sort().join('_')}`
}

/** Every matchup between the teams of each pair of sister groups. */
export function buildSisterFixtures(
  teams: Array<{ id: string; name: string; group: string | null }>,
  pairs: SisterPair[]
): RollingFixture[] {
  const inGroup = (group: string) =>
    teams.filter((t) => t.group === group).sort((a, b) => a.name.localeCompare(b.name))
  return pairs.flatMap(([groupA, groupB]) =>
    inGroup(groupA).flatMap((a) =>
      inGroup(groupB).map((b) => ({
        slotKey: fixtureKey(a.id, b.id),
        groupKey: `${groupA} vs ${groupB}`,
        teamAId: a.id,
        teamBId: b.id,
      }))
    )
  )
}

/**
 * When picks stop counting: the earliest start anyone recorded. A match played before its
 * scheduled time, or given its time afterwards, is caught by the real start of its first map.
 */
function startOf(match: RollingMatch): number | null {
  const times = [match.scheduledAt, match.startedAt, match.endedAt].map(ms).filter(Number.isFinite)
  return times.length > 0 ? Math.min(...times) : null
}

function slotFrom(
  base: Pick<RollingSlot, 'key' | 'kind' | 'groupKey' | 'teamAId' | 'teamBId'>,
  match: RollingMatch | undefined,
  opts: { now: number; closed: boolean; weekOf: (at: number) => number | null }
): RollingSlot {
  const start = match ? startOf(match) : null
  const completed = match?.status === 'completed'
  const winnerId = completed && !match.noShow ? match.winnerId : null

  let state: RollingSlotState = 'open'
  if (completed) state = winnerId ? 'final' : 'void'
  else if (opts.closed || match?.status === 'live' || (start !== null && start <= opts.now))
    state = 'locked'

  return {
    ...base,
    matchId: match?.id ?? null,
    scheduledAt: match?.scheduledAt ?? null,
    startAt: start === null ? null : new Date(start).toISOString(),
    state,
    winnerId,
    counts:
      base.kind !== 'free' ||
      start === null ||
      start - ms(match!.createdAt) >= FREE_MATCH_NOTICE_HOURS * HOUR_MS,
    // The stages come after the regular season, which is all that has weeks.
    week: state === 'final' && start !== null && base.kind !== 'stage' ? opts.weekOf(start) : null,
  }
}

/**
 * Every pickable matchup with its real match, if there is one.
 *
 * An assigned matchup reads the first match between its two teams that isn't an out-of-group
 * game. Every other regular-season match is a free schedule match. A match nobody filed under a
 * stage counts as regular season only until that stage ends, so Swiss pairings stay out.
 * Those have slots of their own, for the matches a stage bracket claims.
 */
export function buildRollingSlots(
  fixtures: RollingFixture[],
  matches: RollingMatch[],
  opts: {
    schedule: SeasonSchedule
    /** Used for week numbers when the regular season has no start date. */
    seasonStartsOn: string | null
    now: number
    /** The whole pick'em was locked or made final. */
    closed?: boolean
  }
): RollingSlot[] {
  const { startsOn, endsOn } = opts.schedule.stages.regular
  const firstDay = startsOn ?? opts.seasonStartsOn
  const weekOf = (at: number) =>
    firstDay ? regularSeasonWeek(firstDay, leagueDay(at), opts.schedule.weekEndDay) : null
  const context = { now: opts.now, closed: opts.closed ?? false, weekOf }

  const time = (m: RollingMatch) => startOf(m) ?? Number.POSITIVE_INFINITY
  const eligible = matches
    .filter((m) => {
      if (m.status === 'cancelled' || m.bracket) return false
      if (m.stage !== null) return m.stage === 'regular'
      return !endsOn || leagueDay(startOf(m) ?? opts.now) <= endsOn
    })
    .sort((a, b) => time(a) - time(b) || ms(a.createdAt) - ms(b.createdAt))

  // A repost takes over the slot of the match it replaced, along with how long that was up. Not when
  // it turned out to be a match of another kind, or when the original is back.
  const active = new Set(matches.filter((m) => m.status !== 'cancelled').map((m) => m.id))
  const taken = new Set<string>()
  const ownSlot = (match: RollingMatch): { key: string; match: RollingMatch } => {
    const from = match.carriedFrom
    const fits = from && from.bracket === (match.bracket ?? null)
    if (!fits || active.has(from.matchId) || taken.has(from.matchId)) {
      return { key: `m_${match.id}`, match }
    }
    taken.add(from.matchId)
    return { key: `m_${from.matchId}`, match: { ...match, createdAt: from.createdAt } }
  }

  const used = new Set<string>()
  const slots = fixtures.map((f) => {
    const match = eligible.find(
      (m) => !m.outOfGroup && fixtureKey(m.teamAId, m.teamBId) === fixtureKey(f.teamAId, f.teamBId)
    )
    if (match) used.add(match.id)
    const { slotKey: key, groupKey, teamAId, teamBId } = f
    return slotFrom({ key, kind: 'assigned', groupKey, teamAId, teamBId }, match, context)
  })

  for (const posted of eligible) {
    if (used.has(posted.id)) continue
    const { key, match } = ownSlot(posted)
    const { teamAId, teamBId } = match
    slots.push(slotFrom({ key, kind: 'free', groupKey: '', teamAId, teamBId }, match, context))
  }

  // Swiss, LCQ and Grudge matches, picked on their brackets once they are on the site.
  const staged = matches.filter((m) => m.bracket && m.status !== 'cancelled')
  // The Grudge Match can be picked before it is posted, so its key can't come from the match.
  const [grudge] = staged
    .filter((m) => m.bracket === 'grudge')
    .sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id))
  for (const match of staged) {
    const { teamAId, teamBId } = match
    const key = match === grudge ? GRUDGE_SLOT_KEY : ownSlot(match).key
    slots.push(
      slotFrom({ key, kind: 'stage', groupKey: match.bracket!, teamAId, teamBId }, match, context)
    )
  }
  return slots
}

/** Why this pick can't be saved, or null if it can. */
export function rollingPickProblem(
  slot: RollingSlot | undefined,
  teamId: string | null,
  ownTeamIds: string[]
): string | null {
  if (!slot) return 'That match isn’t part of this pick’em.'
  if (slot.state !== 'open') return 'That match has started, so its picks are locked.'
  if (teamId === null) return null
  if (teamId !== slot.teamAId && teamId !== slot.teamBId) {
    return 'Pick one of the two teams in that match.'
  }
  const own = [slot.teamAId, slot.teamBId].filter((id) => ownTeamIds.includes(id))
  if (own.length > 0 && !own.includes(teamId)) return 'You can’t pick against your own team.'
  return null
}

/** Whether a pick was in before the match really started. */
export function pickBeatStart(slot: RollingSlot, payload: RollingPayload): boolean {
  const start = ms(slot.startAt)
  if (!Number.isFinite(start)) return true
  return ms(payload.pickedAt[slot.key]) < start
}

export type RollingPickResult = 'correct' | 'wrong' | 'late' | 'uncounted' | 'none'

/** How a final match went for someone, or null while it has no result to score. */
export function rollingPickResult(
  slot: RollingSlot,
  payload: RollingPayload
): RollingPickResult | null {
  if (slot.state !== 'final') return null
  const pick = payload.picks[slot.key]
  if (pick !== slot.teamAId && pick !== slot.teamBId) return 'none'
  if (!slot.counts) return 'uncounted'
  if (!pickBeatStart(slot, payload)) return 'late'
  return pick === slot.winnerId ? 'correct' : 'wrong'
}

/** One point per correct pick. `decided` counts the picks that could have scored. */
export function scoreRolling(slots: RollingSlot[], payload: RollingPayload): RollingScore {
  let score = 0
  let decided = 0
  for (const slot of slots) {
    const result = rollingPickResult(slot, payload)
    if (result === 'correct') score += 1
    if (result === 'correct' || result === 'wrong') decided += 1
  }
  return { score, decided }
}
