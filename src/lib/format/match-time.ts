const formatters = new Map<string, Intl.DateTimeFormat>()

/**
 * Building a formatter costs far more than using one, and a match list formats
 * hundreds of dates, so the browser keeps them. The server must not: there each
 * request renders in its reader's own time zone (lib/server/time-zone.ts).
 */
function format(date: Date, options: Intl.DateTimeFormatOptions): string {
  if (typeof window === 'undefined') {
    return new Intl.DateTimeFormat(undefined, options).format(date)
  }
  const key = JSON.stringify(options)
  let formatter = formatters.get(key)
  if (!formatter) formatters.set(key, (formatter = new Intl.DateTimeFormat(undefined, options)))
  return formatter.format(date)
}

/**
 * A match time in the viewer's zone, led by the weekday: "Sun, Aug 9, 8:00 PM CDT".
 * The year is added for dates outside the current year, so old results stay unambiguous.
 */
export function formatMatchTime(value: string | null | undefined, fallback = 'Date TBD'): string {
  if (!value) return fallback
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return fallback
  return format(date, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}),
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

/**
 * The viewer's calendar day for a match, for grouping a list under day labels:
 * "Sun, Aug 9", with the year for dates outside the current year. Null with no date.
 */
export function formatMatchDay(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  return format(date, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}),
  })
}

/** Just the clock time, for a card under a day label: "8:00 PM CDT". */
export function formatMatchClock(value: string | null | undefined, fallback = 'Time TBD'): string {
  if (!value) return fallback
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return fallback
  return format(date, {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

/**
 * The viewer's week (Monday to Sunday) for a match, for grouping past results:
 * "Week of Aug 3", with the year for weeks outside the current year. Null with no date.
 */
export function formatMatchWeek(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return null
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const label = format(monday, {
    month: 'short',
    day: 'numeric',
    ...(monday.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {}),
  })
  return `Week of ${label}`
}
