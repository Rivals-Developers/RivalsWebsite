// A side can't post a window over time it has already posted or booked: the board would show it
// free during its own scrim, and opponents could book it twice. A player on a team shares its time.
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { leagueTeamOf, playersOf, type Side } from './sides'

const HOUR = 3_600_000
/** The longest a booked scrim runs, so older bookings can't reach `start`. */
const MAX_SCRIM_MS = 12 * HOUR

export type OwnOverlap = 'open' | 'booked' | null

type Span = { start: number; end: number }
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end

/**
 * What of `side`'s own time `[start, end)` collides with: an open request (other than
 * `exceptRequestId`, the one being edited) or a booked scrim on either side of the booking.
 */
export async function findOwnOverlap(
  side: Side,
  start: Date,
  end: Date,
  now: Date,
  exceptRequestId?: string
): Promise<OwnOverlap> {
  const span = { start: +start, end: +end }
  const since = new Date(+now - MAX_SCRIM_MS).toISOString()
  const teamId = await leagueTeamOf(side)
  const players = new Set([side.profileId, ...(teamId ? await playersOf(teamId) : [])])
  const ours = [teamId && `team_id.eq.${teamId}`, `profile_id.in.(${[...players].join(',')})`]
    .filter(Boolean)
    .join(',')
  const [{ data: requests, error: re }, { data: sent, error: se }] = await Promise.all([
    supabaseAdmin
      .from('scrim_requests')
      .select('id, status, window_start, window_end, map_count, accepted_offer_id')
      .or(ours)
      .in('status', ['open', 'booked'])
      .gt('window_end', since),
    supabaseAdmin
      .from('scrim_offers')
      .select('proposed_at, block_count, request_id')
      .or(ours)
      .eq('status', 'accepted')
      .gt('proposed_at', since),
  ])
  if (re || se) throw new Error('Failed to check your scrim times.')

  type RequestRow = {
    id: string
    status: string
    window_start: string
    window_end: string
    map_count: number
    accepted_offer_id: string | null
  }
  const rows = (requests ?? []) as RequestRow[]
  const open = rows.some(
    (r) =>
      r.status === 'open' &&
      r.id !== exceptRequestId &&
      overlaps(span, { start: Date.parse(r.window_start), end: Date.parse(r.window_end) })
  )
  if (open) return 'open'

  // Booked as the poster: the accepted offer holds the scrim's time.
  const booked = rows.filter((r) => r.status === 'booked' && r.accepted_offer_id)
  type OfferRow = { proposed_at: string; block_count: number | null; request_id: string }
  const sentRows = (sent ?? []) as OfferRow[]
  const [{ data: accepted, error: ae }, { data: sentRequests, error: sre }] = await Promise.all([
    booked.length
      ? supabaseAdmin
          .from('scrim_offers')
          .select('proposed_at, block_count, request_id')
          .in(
            'id',
            booked.map((r) => r.accepted_offer_id)
          )
      : Promise.resolve({ data: [], error: null }),
    // Booked as the one who offered: an old offer may have no block count; its request's maps rule.
    sentRows.some((o) => o.block_count == null)
      ? supabaseAdmin
          .from('scrim_requests')
          .select('id, map_count')
          .in(
            'id',
            sentRows.map((o) => o.request_id)
          )
      : Promise.resolve({ data: [], error: null }),
  ])
  if (ae || sre) throw new Error('Failed to check your scrim times.')

  const mapCount = new Map<string, number>()
  for (const r of rows) mapCount.set(r.id, r.map_count)
  for (const r of (sentRequests ?? []) as { id: string; map_count: number }[])
    mapCount.set(r.id, r.map_count)
  const scrims = [...((accepted ?? []) as OfferRow[]), ...sentRows]
  const clash = scrims.some((o) => {
    const at = Date.parse(o.proposed_at)
    const hours = o.block_count ?? mapCount.get(o.request_id) ?? 1
    return overlaps(span, { start: at, end: at + hours * HOUR })
  })
  return clash ? 'booked' : null
}

/** `teamOnly`: the time may be a teammate's, which this player can't edit. */
export function overlapMessage(kind: Exclude<OwnOverlap, null>, teamOnly = false): string {
  if (teamOnly)
    return kind === 'open'
      ? 'Your team already has a request open at that time.'
      : 'Your team has a scrim booked at that time.'
  return kind === 'open'
    ? 'You already have a request open at that time. Edit it instead of posting another.'
    : 'You have a scrim booked at that time.'
}
