import { LEAGUE_TIME_ZONE } from './meta'

const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: LEAGUE_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  weekday: 'short',
})

type WallClock = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  weekday: number
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** The Central wall clock at instant `date`. */
export function centralClock(date: Date): WallClock {
  const parts = Object.fromEntries(PARTS.formatToParts(date).map((p) => [p.type, p.value]))
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(String(parts.weekday).toLowerCase().slice(0, 3)),
  }
}

/** Minutes Central is behind UTC at instant `ms` (300 in summer, 360 in winter). */
function centralOffsetMinutes(ms: number): number {
  const c = centralClock(new Date(ms))
  const asUtc = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute)
  return Math.round((Math.floor(ms / 60_000) * 60_000 - asUtc) / 60_000)
}

/** The instant a Central wall-clock time happens. */
export function centralToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): Date {
  const naive = Date.UTC(year, month - 1, day, hour, minute)
  // The offset depends on the instant, so correct twice across a DST change.
  let utc = naive + centralOffsetMinutes(naive) * 60_000
  utc = naive + centralOffsetMinutes(utc) * 60_000
  return new Date(utc)
}

const CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: LEAGUE_TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'short',
})

export function parseCentralDateTime(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
  if (!match) return null

  const [, year, month, day, hour, minute] = match
  if (+year < 100) return null
  const date = centralToUtc(+year, +month, +day, +hour, +minute)
  const wallTime = value.replace('T', ' ')
  if (CLOCK.format(date) !== wallTime) return null

  // The fall-back hour occurs twice. Require an unambiguous time.
  if ([-1, 1].some((hours) => CLOCK.format(+date + hours * 3_600_000) === wallTime)) return null
  return date
}
