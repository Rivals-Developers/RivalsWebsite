// The sub finder's rules, shared by the page and the server.
import { centralClock } from '#lib/central-time.ts'
import { rankBaseValue, rankValue } from '#lib/ranks/ranks.ts'

/** Index is the weekday number stored in `sub_availability.days`. */
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const ROLES = ['Duelist', 'Initiator', 'Controller', 'Sentinel', 'Flex'] as const
export type Role = (typeof ROLES)[number]

/** Central hours a match can start that the form offers: 9 AM to 11 PM. */
export const START_HOURS = Array.from({ length: 15 }, (_, i) => i + 9)

export const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`

/** How many days a player can stay available before confirming again. */
export const DURATIONS = [7, 14, 30]

const DAY_MS = 24 * 60 * 60_000

export type Availability = {
  days: number[]
  /** Empty on entries saved before roles were asked for. */
  roles: Role[]
  /** Central hours a match can start, both included; null is no limit. */
  earliestStart: number | null
  latestStart: number | null
  availableUntil: string
}

export type AvailableSub = Availability & {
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
  discord: string | null
  /** The bot can only message a player whose login has a Discord account. */
  canMessage: boolean
}

export type ParsedAvailability =
  | {
      ok: true
      value: {
        days: number[]
        roles: Role[]
        earliest_start: number | null
        latest_start: number | null
        available_until: string
      }
    }
  | { ok: false; error: string }

export function parseAvailability(form: FormData, now: Date): ParsedAvailability {
  const raw = form.getAll('days').map(String)
  if (raw.some((day) => !/^[0-6]$/.test(day))) return { ok: false, error: 'Pick valid days.' }
  const days = [...new Set(raw.map(Number))].sort()
  if (!days.length) return { ok: false, error: 'Pick at least one day you can play.' }

  const picked = form.getAll('roles').map(String)
  const roles = ROLES.filter((role) => picked.includes(role))
  if (!roles.length) return { ok: false, error: 'Pick at least one role you can play.' }

  const earliest = String(form.get('earliest_start') ?? '')
  const latest = String(form.get('latest_start') ?? '')
  if ([earliest, latest].some((hour) => hour && !START_HOURS.map(String).includes(hour)))
    return { ok: false, error: 'Pick valid start times.' }
  if (earliest && latest && Number(earliest) > Number(latest))
    return { ok: false, error: 'The earliest start has to be before the latest.' }

  const duration = Number(form.get('duration'))
  if (!DURATIONS.includes(duration)) return { ok: false, error: 'Pick how long you are available.' }

  return {
    ok: true,
    value: {
      days,
      roles,
      earliest_start: earliest ? Number(earliest) : null,
      latest_start: latest ? Number(latest) : null,
      available_until: new Date(now.getTime() + duration * DAY_MS).toISOString(),
    },
  }
}

/** Whether a match starting then is on a day and at a time the player picked, in Central time. */
export function canPlayAt(
  sub: Pick<Availability, 'days' | 'earliestStart' | 'latestStart'>,
  scheduledAt: string
): boolean {
  const { weekday, hour, minute } = centralClock(new Date(scheduledAt))
  const start = hour + minute / 60
  return (
    sub.days.includes(weekday) &&
    start >= (sub.earliestStart ?? 0) &&
    start <= (sub.latestStart ?? 24)
  )
}

/** The start times a player can make, e.g. "7 PM to 9 PM starts". */
export function startsLabel({
  earliestStart: from,
  latestStart: to,
}: Pick<Availability, 'earliestStart' | 'latestStart'>): string {
  if (from === null && to === null) return 'Any time'
  if (to === null) return `Starts from ${hourLabel(from!)}`
  if (from === null) return `Starts by ${hourLabel(to)}`
  return from === to ? `${hourLabel(from)} starts` : `${hourLabel(from)} to ${hourLabel(to)} starts`
}

export type SubFilters = {
  /** Lowest and highest rank tier, e.g. "Gold"; empty for no limit. */
  minRank: string
  maxRank: string
  /** Highest rating; null for no limit. */
  maxRating: number | null
  /** Empty for any role. Flex players fit every role. */
  role: Role | ''
  /** Weekday number; null for any day. */
  day: number | null
  /** When the match starts; null for no match. */
  scheduledAt: string | null
  /** The team being played, whose players can't sub against it; null for none. */
  opponentId: string | null
}

/** A player with no rank or rating on file is left out once that filter is set. */
export function filterSubs(subs: AvailableSub[], filters: SubFilters): AvailableSub[] {
  const min = tierValue(filters.minRank)
  const max = tierValue(filters.maxRank)
  return subs.filter((sub) => {
    if (filters.opponentId && sub.team?.id === filters.opponentId) return false
    if (filters.role && !sub.roles.includes(filters.role) && !sub.roles.includes('Flex'))
      return false
    if (filters.scheduledAt && !canPlayAt(sub, filters.scheduledAt)) return false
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
