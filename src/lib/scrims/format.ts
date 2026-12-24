// Display helpers for the scrim finder. Times read in Central, the league's clock.
import { centralClock } from '#lib/central-time.ts'
import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
import { ordinal } from '#lib/format/ordinal.ts'
import { blockEnd, type Offer, type ScrimRequest, type Team } from './rules'

const tz = { timeZone: LEAGUE_TIME_ZONE }
export const fmtDay = (d: Date) =>
  d.toLocaleDateString(undefined, { ...tz, weekday: 'short', month: 'short', day: 'numeric' })
export const fmtTime = (d: Date) =>
  d.toLocaleTimeString(undefined, { ...tz, hour: 'numeric', minute: '2-digit' })
export const fmtHour = (d: Date) => d.toLocaleTimeString(undefined, { ...tz, hour: 'numeric' })
export const fmtTimelineTime = (d: Date) => (ctHour(d) % 1 === 0 ? fmtHour(d) : fmtTime(d))

/** The viewer's own clock for `d`, or '' when it reads the same as Central. */
export const fmtLocal = (d: Date) => {
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
  if (day !== fmtDay(d)) return `${day} at ${time} your time`
  return time === fmtTime(d) ? '' : `${time} your time`
}
/**
 * The viewer's local window as one span — "7:00 PM–9:00 PM local" — so a local time never
 * reads as the end of the Central range it follows. '' when local reads the same as Central.
 */
export const fmtLocalWindow = (a: Date, b: Date) => {
  if (!fmtLocal(a) && !fmtLocal(b)) return ''
  const t = (d: Date) =>
    d.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: d.getMinutes() ? '2-digit' : undefined,
    })
  const day = (d: Date) =>
    d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
  const start = day(a) === fmtDay(a) ? '' : day(a) + ' '
  const end =
    day(a) === day(b) ? '' : ', ends ' + b.toLocaleDateString(undefined, { weekday: 'short' })
  return `${start}${t(a)}–${t(b)} local${end}`
}
export const fmtWindow = (a: Date, b: Date) => {
  const endTime = `${fmtTime(b)}\u00a0CT`
  return fmtDay(a) === fmtDay(b)
    ? `${fmtDay(a)} at ${fmtTime(a)}–${endTime}`
    : `${fmtDay(a)} ${fmtTime(a)} → ${fmtDay(b)} ${endTime}`
}
/** Central only, for tight lists; pair with `title={fmtLocal(d)}`. */
export const fmtWhenCT = (d: Date) => `${fmtDay(d)} at ${fmtTime(d)} CT`
export const fmtWhen = (d: Date) => {
  const local = fmtLocal(d)
  return `${fmtDay(d)} at ${fmtTime(d)} CT${local ? ` (${local})` : ''}`
}
export const offerRange = (start: Date, blocks?: number) =>
  blocks ? `${fmtTime(start)}–${fmtTime(blockEnd(start, blocks))}` : fmtTime(start)
export const offerWhen = (o: Pick<Offer, 'proposed_at' | 'block_count'>) =>
  o.block_count
    ? fmtWindow(o.proposed_at, blockEnd(o.proposed_at, o.block_count))
    : fmtWhenCT(o.proposed_at)
export const formatLabel = (r: Pick<ScrimRequest, 'map_count'>) =>
  `${r.map_count} ${r.map_count === 1 ? 'map' : 'maps'}`

/** Hours past midnight Central (e.g. 21.5 = 9:30 PM), for placing things on a time axis. */
export function ctHour(d: Date) {
  const { hour, minute } = centralClock(d)
  return hour + minute / 60
}

/** Evening axis shared by every card's rail: 3 PM to 1 AM Central, as 0–100%. */
const axisX = (d: Date) => {
  const h = ctHour(d)
  return ((h < 3 ? h + 24 : h) - 15) * 10
}
const clampPct = (x: number) => Math.min(100, Math.max(0, x))
export const eveningLeft = (d: Date) => clampPct(axisX(d))
export function eveningSpan(a: Date, b: Date) {
  const x = axisX(a)
  return { left: clampPct(x), right: clampPct(x + (+b - +a) / 360_000) }
}

/** Rough time left until `to`: "in 1d 3h", "in 4h", "in 25 min". */
export function startsIn(to: Date, now: Date) {
  const min = Math.max(1, Math.ceil((+to - +now) / 60_000))
  const h = Math.floor(min / 60)
  if (h >= 24) return `in ${Math.floor(h / 24)}d ${h % 24}h`
  return h ? `in ${h}h` : `in ${min} min`
}

/** "Ends in 25 min" for a window closing within the hour, else ''. */
export function endsSoon(r: ScrimRequest, now: Date) {
  const min = Math.ceil((+r.window_end - +now) / 60_000)
  return min > 0 && min <= 60 ? `Ends in ${min} min` : ''
}

export type Art = Record<string, string>
export const artFor = (art: Art, map: string | undefined) => (map && art[map.toLowerCase()]) || null

/** "3rd, 5–2", or '' before the team has a standing. */
export const fmtStanding = ({ standing: s }: Team) =>
  s ? `${ordinal(s.rank)}, ${s.wins}–${s.losses}` : ''
