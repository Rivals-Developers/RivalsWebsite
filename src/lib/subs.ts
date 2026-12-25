// The sub finder's rules, shared by the page and the server.
import { centralClock } from '#lib/central-time.ts'
import { rankBaseValue, rankValue } from '#lib/ranks/ranks.ts'

/** Index is the weekday number stored in `sub_availability.days`. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const NOTE_MAX = 200
/** How many days a player can stay available before confirming again. */
export const DURATIONS = [7, 14, 30]

const DAY_MS = 24 * 60 * 60_000

export type AvailableSub = {
  profileId: string
  name: string
  riotId: string | null
  rank: string | null
  peakRank: string | null
  /** The rank is from an earlier season's signup. */
  oldRank: boolean
  /** Null until the season's ratings are released, or when they have none. */
  rating: number | null
  /** The team they are rostered on this season. */
  team: { id: string; name: string } | null
  days: number[]
  note: string | null
  availableUntil: string
  discord: string | null
  /** The bot can only message a player whose login has a Discord account. */
  canMessage: boolean
}

export type Availability = { days: number[]; note: string | null; availableUntil: string }

export type ParsedAvailability =
  | { ok: true; value: { days: number[]; note: string | null; available_until: string } }
  | { ok: false; error: string }

export function parseAvailability(form: FormData, now: Date): ParsedAvailability {
  const raw = form.getAll('days').map(String)
  if (raw.some((day) => !/^[0-6]$/.test(day))) return { ok: false, error: 'Pick valid days.' }
  const days = [...new Set(raw.map(Number))].sort()
  if (!days.length) return { ok: false, error: 'Pick at least one day you can play.' }

  const note = String(form.get('note') ?? '').trim()
  if (note.length > NOTE_MAX)
    return { ok: false, error: `Keep the note under ${NOTE_MAX} characters.` }

  const duration = Number(form.get('duration'))
  if (!DURATIONS.includes(duration)) return { ok: false, error: 'Pick how long you are available.' }

  return {
    ok: true,
    value: {
      days,
      note: note || null,
      available_until: new Date(now.getTime() + duration * DAY_MS).toISOString(),
    },
  }
}

/** The Central weekday a match is played on, as stored in `days`. */
export const matchWeekday = (scheduledAt: string) => centralClock(new Date(scheduledAt)).weekday

export type SubFilters = {
  /** Lowest and highest rank tier, e.g. "Gold"; empty for no limit. */
  minRank: string
  maxRank: string
  /** Highest rating; null for no limit. */
  maxRating: number | null
  /** Weekday number; null for any day. */
  day: number | null
  /** The team being played, whose players can't sub against it; null for none. */
  opponentId: string | null
}

/** A player with no rank or rating on file is left out once that filter is set. */
export function filterSubs(subs: AvailableSub[], filters: SubFilters): AvailableSub[] {
  const min = tierValue(filters.minRank)
  const max = tierValue(filters.maxRank)
  return subs.filter((sub) => {
    if (filters.opponentId && sub.team?.id === filters.opponentId) return false
    const rank = rankBaseValue(sub.rank)
    if ((min || max) && !rank) return false
    if (min && rank < min) return false
    if (max && rank > max) return false
    if (filters.maxRating !== null && (sub.rating === null || sub.rating > filters.maxRating))
      return false
    return filters.day === null || sub.days.includes(filters.day)
  })
}

export const RANK_TIERS = [
  'Iron',
  'Bronze',
  'Silver',
  'Gold',
  'Platinum',
  'Diamond',
  'Ascendant',
  'Immortal',
  'Radiant',
]

/** Radiant has no divisions; every other tier parses with one. */
const tierValue = (tier: string) =>
  tier ? rankBaseValue(tier === 'Radiant' ? tier : `${tier} 1`) : 0

/** Highest rank first, then by name. */
export const bySkill = (a: AvailableSub, b: AvailableSub) =>
  rankValue(b.rank) - rankValue(a.rank) || a.name.localeCompare(b.name)

/** Where a sub request DM is recorded in `discord_posts`: one per match, team and player. */
export const SUB_REQUEST_KIND = 'sub_request_dm'
export const subRequestSubject = (matchId: string, teamId: string, profileId: string) =>
  `${matchId}:${teamId}:${profileId}`
