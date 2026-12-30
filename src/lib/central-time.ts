import { LEAGUE_TIME_ZONE } from './meta'

const partsByZone = new Map<string, Intl.DateTimeFormat>()

function partsFormat(timeZone: string): Intl.DateTimeFormat {
  let format = partsByZone.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    })
    partsByZone.set(timeZone, format)
  }
  return format
}

type WallClock = {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  weekday: number
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** The wall clock in `timeZone` at instant `date`. */
export function zonedClock(date: Date, timeZone: string): WallClock {
  const parts = Object.fromEntries(
    partsFormat(timeZone)
      .formatToParts(date)
      .map((p) => [p.type, p.value])
  )
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: WEEKDAYS.indexOf(String(parts.weekday).toLowerCase().slice(0, 3)),
  }
}

/** The Central wall clock at instant `date`. */
export function centralClock(date: Date): WallClock {
  return zonedClock(date, LEAGUE_TIME_ZONE)
}

/** The league's calendar day at an instant, as `YYYY-MM-DD`. */
export function leagueDay(at: number): string {
  const { year, month, day } = centralClock(new Date(at))
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Minutes `timeZone` is behind UTC at instant `ms` (Central: 300 in summer, 360 in winter). */
function offsetMinutes(ms: number, timeZone: string): number {
  const c = zonedClock(new Date(ms), timeZone)
  const asUtc = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute)
  return Math.round((Math.floor(ms / 60_000) * 60_000 - asUtc) / 60_000)
}

/** The instant a wall-clock time in `timeZone` happens. */
export function zonedToUtc(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): Date {
  const naive = Date.UTC(year, month - 1, day, hour, minute)
  // The offset depends on the instant, so correct twice across a DST change.
  let utc = naive + offsetMinutes(naive, timeZone) * 60_000
  utc = naive + offsetMinutes(utc, timeZone) * 60_000
  return new Date(utc)
}

/** The instant a Central wall-clock time happens. */
export function centralToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): Date {
  return zonedToUtc(LEAGUE_TIME_ZONE, year, month, day, hour, minute)
}

const CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: LEAGUE_TIME_ZONE,
  dateStyle: 'short',
  timeStyle: 'short',
})

/** `date` as a Central wall-clock `YYYY-MM-DDTHH:MM`, the value a datetime-local input takes. */
export function centralInputValue(date: Date): string {
  const c = centralClock(date)
  const p2 = (n: number) => String(n).padStart(2, '0')
  return `${c.year}-${p2(c.month)}-${p2(c.day)}T${p2(c.hour)}:${p2(c.minute)}`
}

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
