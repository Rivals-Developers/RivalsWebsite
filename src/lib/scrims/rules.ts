// Scrim finder types and scheduling helpers (slots, overlap). Moves live in lifecycle.ts.

export type Team = {
  id: string
  name: string
  tag: string | null
  logo_url: string | null
  /** League place and series record; absent before the season's first results. */
  standing?: { rank: number; wins: number; losses: number } | null
  /**
   * The league team this side plays for this season: a league team's own id, or the team a
   * pickup player is rostered on. Null for a player on no team; absent when not loaded.
   */
  league?: string | null
  /** Whether anyone can open this side's team page: not for pickup players or queued teams. */
  has_page?: boolean
}
export type Offer = {
  id: string
  team: Team
  proposed_at: Date
  chat?: boolean
  block_count?: number
  note: string
  status: 'pending' | 'accepted' | 'declined' | 'cancelled'
  /** Whether the viewer may act for the side that sent it; see `manage` on a request. */
  manage?: boolean
}
type RequestBase = {
  id: string
  team: Team
  window_start: Date
  window_end: Date
  map_count: number
  maps: string[]
  note: string
  /** Poster's heads-up that part of the window is tight; '' when there is none. */
  time_crunch: string
  offers: Offer[]
  /**
   * False when the viewer can't act for the poster. A player sees their whole team's scrims, but
   * only its captains and managers, or whoever posted one, can change it. Absent means they can.
   */
  manage?: boolean
}
/** `threadUrl` is the bot's private Discord thread for the two sides, once it exists. */
export type Booking = {
  offer: Offer
  thread: 'creating' | 'ready' | 'manual' | 'failed'
  threadUrl: string | null
}
/** A booked request always has its booking, and no other request does. */
export type ScrimRequest =
  | (RequestBase & { status: 'open' | 'withdrawn' | 'closed'; booked: null })
  | (RequestBase & { status: 'booked'; booked: Booking })
export type BookedRequest = Extract<ScrimRequest, { status: 'booked' }>
export const isBooked = (r: ScrimRequest): r is BookedRequest => r.status === 'booked'
/** Whether the viewer, on team `me`, may cancel or chat about a booking, not just see it. */
export const managesBooking = (r: BookedRequest, me: string) =>
  (r.team.id === me && r.manage !== false) ||
  (r.booked.offer.team.id === me && r.booked.offer.manage !== false)
export type ScrimAction =
  | { kind: 'accept'; request: ScrimRequest; offer: Offer }
  | { kind: 'withdraw'; request: ScrimRequest }
  | { kind: 'cancel'; request: BookedRequest }

/**
 * A signed-in player's own pickup side, named after them. In preseason lineups are still
 * being trialled, so anyone signed in can scrim without a league team.
 */
export const personalTeam = (
  profile: { id: string; display_name?: string | null },
  league: string | null = null
): Team => ({
  id: profile.id,
  // Never the email: this name is shown to everyone on /scrims and in #scrims.
  name: `${profile.display_name?.trim() || 'Player'} Team`,
  tag: null,
  logo_url: null,
  league,
})

/**
 * Two sides that play for the same league team: a captain and one of their players, or two
 * teammates on their pickup sides. Once teams are set they can't scrim each other.
 */
export const sameLeagueTeam = (a: Team, b: Team) => !!a.league && a.league === b.league

/** Maps to offer when the map list can't be loaded. The real choices come from `MapOption`s. */
export const MAP_POOL = ['Haven', 'Corrode', 'Breeze', 'Split', 'Abyss', 'Pearl', 'Bind'] as const
/** A map a request may ask for; `inPool` is false for maps outside the season's current pool. */
export type MapOption = { name: string; inPool: boolean }
export const FALLBACK_MAP_OPTIONS: MapOption[] = MAP_POOL.map((name) => ({ name, inPool: true }))
export const SCRIM_THREAD_WINDOW_MS = 6 * 3_600_000
export const blockEnd = (start: Date, count: number) => new Date(+start + count * 3_600_000)
export const availableBlocks = (r: ScrimRequest, start: Date) =>
  Math.min(r.map_count, Math.floor((+r.window_end - +start) / 3_600_000))
/** Offer starts fall every 15 minutes. scrim_edit_request (SQL) checks the same step. */
export const SLOT_MS = 900_000

/** Upcoming 15-minute slots inside a window, measured from its original start. */
export function slots(r: ScrimRequest, after: Date) {
  const start = +r.window_start
  const elapsed = Math.max(0, Math.floor((+after - start) / SLOT_MS) + 1)
  const out: Date[] = []
  for (let t = start + elapsed * SLOT_MS; t < +r.window_end; t += SLOT_MS) out.push(new Date(t))
  return out
}

/** Upcoming starts with at least one hour left in the window: the times anyone can still offer. */
export const bookableStarts = (r: ScrimRequest, now: Date) =>
  slots(r, now).filter((d) => availableBlocks(r, d) > 0)

export type AvailabilityRange = { start: Date; end: Date }
export const isFittingStart = (time: Date, ranges: AvailabilityRange[]) =>
  ranges.some(({ start, end }) => time >= start && time < end)

/** Where `r` overlaps my open windows, merged, keeping only ranges with an upcoming start. */
export function fitWithMine(mine: ScrimRequest[], r: ScrimRequest, now: Date) {
  const starts = slots(r, now)
  const intersections = mine
    .map((m) => ({
      start: new Date(Math.max(+m.window_start, +r.window_start)),
      end: new Date(Math.min(+m.window_end, +r.window_end)),
    }))
    .filter(({ start, end }) => start < end)
    .sort((a, b) => +a.start - +b.start)
  const ranges: AvailabilityRange[] = []
  for (const intersection of intersections) {
    const previous = ranges.at(-1)
    if (previous && intersection.start <= previous.end) {
      if (intersection.end > previous.end) previous.end = intersection.end
    } else {
      ranges.push(intersection)
    }
  }
  return ranges.filter((range) => starts.some((time) => isFittingStart(time, [range])))
}
