// Pure calendar & block-placement logic for the scrim finder's QuickPost composer.
import { centralClock, centralToUtc, parseCentralDateTime } from '$lib/central-time'
import { MAP_POOL } from './rules'

export const ANY_MAP = '*'
export const MAX_BLOCK_MAPS = 5
/** Evening calendar hours in Central time: 3 PM through 12 AM (ending 1 AM, 10 one-hour rows). */
export const CALENDAR_START_HOUR = 15
export const CALENDAR_END_HOUR = 25
export const CALENDAR_HOURS = Array.from(
  { length: CALENDAR_END_HOUR - CALENDAR_START_HOUR },
  (_, i) => CALENDAR_START_HOUR + i
)

export type PlacedBlock = {
  id: string
  dayIso: string
  startHour: number
  start: Date
  end: Date
  slots: string[]
}

export type GhostPlacement = {
  dayIso: string
  startHour: number
  duration: number
  start: Date
  end: Date
  blocked: boolean
}

const p2 = (n: number) => String(n).padStart(2, '0')

/** Shift an ISO calendar date (`YYYY-MM-DD`) by `delta` days without local-timezone drift. */
export function addDaysIso(dayIso: string, delta: number): string {
  const [y, m, d] = dayIso.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + delta))
  return `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`
}

/** Today's ISO calendar date in Central time. */
export function centralTodayIso(now: Date): string {
  const c = centralClock(now)
  return `${c.year}-${p2(c.month)}-${p2(c.day)}`
}

/**
 * The Central-time instant for `dayIso` at `hour`:00, supporting `hour >= 24` as the
 * next calendar day (so 24 = midnight 12 AM, 25 = 1 AM).
 */
export function slotDate(dayIso: string, hour: number): Date | null {
  const dayOffset = Math.floor(hour / 24)
  const clockHour = ((hour % 24) + 24) % 24
  const targetDay = dayOffset ? addDaysIso(dayIso, dayOffset) : dayIso
  // On fall-back night an hour happens twice, and parseCentralDateTime refuses it. A calendar
  // column still needs that instant (its end), so take the one centralToUtc gives.
  const [y, m, d] = targetDay.split('-').map(Number) as [number, number, number]
  return (
    parseCentralDateTime(`${targetDay}T${p2(clockHour)}:00`) ?? centralToUtc(y, m, d, clockHour, 0)
  )
}

/**
 * The 7 upcoming days shown in the composer calendar. Skips today once its last
 * calendar row (`CALENDAR_END_HOUR - 1`, midnight CT) has already started.
 */
export function calendarDays(now: Date, count = 7): string[] {
  const today = centralTodayIso(now)
  const lastTodayStart = slotDate(today, CALENDAR_END_HOUR - 1)
  const startDay = lastTodayStart && lastTodayStart > now ? today : addDaysIso(today, 1)
  return Array.from({ length: count }, (_, i) => addDaysIso(startDay, i))
}

/** Format an integer hour (`15..25`) as a short Central label ("3 PM", "12 AM", "1 AM"). */
export function formatHourShort(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return '12 AM'
  if (h === 12) return '12 PM'
  return h < 12 ? `${h} AM` : `${h - 12} PM`
}

/** Format a compact range like "7–9 PM" or "11 PM–1 AM". */
export function formatHourRange(startHour: number, duration: number): string {
  const endHour = startHour + duration
  const s = ((startHour % 24) + 24) % 24
  const e = ((endHour % 24) + 24) % 24
  const sPeriod = s < 12 ? 'AM' : 'PM'
  const ePeriod = e < 12 ? 'AM' : 'PM'
  const sNum = s % 12 || 12
  const eNum = e % 12 || 12
  return sPeriod === ePeriod
    ? `${sNum}–${eNum} ${ePeriod}`
    : `${sNum} ${sPeriod}–${eNum} ${ePeriod}`
}

/**
 * Compute where a `duration`-hour ghost block lands when hovering/focusing `(dayIso, hoveredHour)`.
 * Clamps near the bottom of the evening track so the whole block fits inside the day column,
 * and returns `null` if no valid future start exists there.
 */
export function resolveGhostPlacement(params: {
  dayIso: string
  hoveredHour: number
  duration: number
  now: Date
  placed: Pick<PlacedBlock, 'start' | 'end'>[]
}): GhostPlacement | null {
  const { dayIso, hoveredHour, duration, now, placed } = params
  if (duration < 1 || duration > MAX_BLOCK_MAPS) return null
  const maxStart = CALENDAR_END_HOUR - duration
  const startHour = Math.max(CALENDAR_START_HOUR, Math.min(hoveredHour, maxStart))
  const start = slotDate(dayIso, startHour)
  if (!start || start <= now) return null
  const end = new Date(+start + duration * 3_600_000)
  const blocked = placed.some((b) => start < b.end && end > b.start)
  return { dayIso, startHour, duration, start, end, blocked }
}

/** Convert block slots (concrete map names + `ANY_MAP` wildcards) into the server `post` payload. */
export function toPostMaps(slots: string[]): { map_count: number; maps: string[] } {
  const maps = slots.filter((s) => s !== ANY_MAP && (MAP_POOL as readonly string[]).includes(s))
  return { map_count: slots.length, maps }
}

/** Compact label for a block's map list, handling wildcards cleanly. */
export function formatSlotsSummary(slots: string[]): string {
  const concrete = slots.filter((s) => s !== ANY_MAP)
  const anyCount = slots.length - concrete.length
  if (!slots.length) return ''
  if (!concrete.length) return anyCount === 1 ? 'Any map' : `Any map ×${anyCount}`
  if (!anyCount) return concrete.join(' · ')
  return `${concrete.join(' · ')} + ${anyCount} any`
}

/**
 * Clip an existing time span (`windowStart..windowEnd`) onto a day column's evening track
 * (`CALENDAR_START_HOUR..CALENDAR_END_HOUR`), returning row offset and span in hours, or `null`
 * if it doesn't intersect that day's visible track.
 */
export function clipToDayTrack(
  windowStart: Date,
  windowEnd: Date,
  dayIso: string
): { startRow: number; spanRows: number } | null {
  const trackStart = slotDate(dayIso, CALENDAR_START_HOUR)
  const trackEnd = slotDate(dayIso, CALENDAR_END_HOUR)
  if (!trackStart || !trackEnd) return null
  const a = Math.max(+windowStart, +trackStart)
  const b = Math.min(+windowEnd, +trackEnd)
  if (b <= a) return null
  return {
    startRow: (a - +trackStart) / 3_600_000,
    spanRows: (b - a) / 3_600_000,
  }
}

/** Row position (0..10) of `now` on `dayIso`'s evening track, or `null` if outside it. */
export function nowTrackRow(now: Date, dayIso: string): number | null {
  const trackStart = slotDate(dayIso, CALENDAR_START_HOUR)
  const trackEnd = slotDate(dayIso, CALENDAR_END_HOUR)
  if (!trackStart || !trackEnd) return null
  if (+now < +trackStart || +now > +trackEnd) return null
  return (+now - +trackStart) / 3_600_000
}
