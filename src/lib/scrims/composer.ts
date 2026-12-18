// Pure calendar & block-placement logic for the scrim finder's QuickPost composer.
import { centralClock, centralToUtc, parseCentralDateTime } from '$lib/central-time'

import { MAX_MAPS } from './input'

export const MAX_BLOCK_MAPS = MAX_MAPS
/**
 * Calendar hours in Central time: each day column runs 6 AM to 6 AM the next morning, so every
 * hour can be picked and a late block (11 PM–1 AM) stays in one column. 24 one-hour rows.
 */
export const CALENDAR_START_HOUR = 6
export const CALENDAR_END_HOUR = 30
/** The row the calendar opens scrolled to: 3 PM, where most scrims are. */
export const CALENDAR_FOCUS_HOUR = 15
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
  /** Maps to play: the block is this many hours long. */
  hours: number
  /** Maps the poster would play; empty means any. May list more maps than `hours`. */
  maps: string[]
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
 * calendar row (`CALENDAR_END_HOUR - 1`, 5 AM CT the next morning) has already started.
 */
export function calendarDays(now: Date, count = 7): string[] {
  const today = centralTodayIso(now)
  const lastTodayStart = slotDate(today, CALENDAR_END_HOUR - 1)
  const startDay = lastTodayStart && lastTodayStart > now ? today : addDaysIso(today, 1)
  return Array.from({ length: count }, (_, i) => addDaysIso(startDay, i))
}

/** Format an integer hour (`6..30`) as a short Central label ("3 PM", "12 AM", "1 AM"). */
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

/** A block's maps as the server `post` payload. The server checks the names against the map list. */
export function toPostMaps(hours: number, maps: string[]): { map_count: number; maps: string[] } {
  return { map_count: hours, maps: [...maps] }
}

/**
 * Compact label for what a block plays. Fewer maps than hours leaves the rest open ("+ 1 any");
 * more maps than hours are choices ("1 of Haven / Bind / Pearl").
 */
export function formatMapsSummary(hours: number, maps: string[]): string {
  if (!maps.length) return hours === 1 ? 'Any map' : `Any map ×${hours}`
  if (maps.length > hours) return `${hours} of ${maps.join(' / ')}`
  if (maps.length === hours) return maps.join(' · ')
  return `${maps.join(' · ')} + ${hours - maps.length} any`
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
