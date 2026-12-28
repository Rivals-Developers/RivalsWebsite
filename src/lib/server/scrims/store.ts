// Reads scrim rows into the lifecycle's shape and writes a transition's effects back.
import { error } from '@sveltejs/kit'
import { dev } from '$app/env'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import type { Effect, Refusal } from '#lib/scrims/lifecycle.ts'
import { type Booking, type Offer, type ScrimRequest, type Team } from '#lib/scrims/rules.ts'
import { scrimThreadUrl, scrimThreadsEnabled } from './discord'
import {
  leagueTeamsOf,
  manages,
  ownerOf,
  profileIdsOf,
  sideOf,
  type Side,
  type SideRow,
} from './sides'

export const REQUEST_COLUMNS =
  'id, team_id, profile_id, window_start, window_end, map_count, maps, note, time_crunch, status, accepted_offer_id'
export const OFFER_COLUMNS =
  'id, request_id, team_id, profile_id, proposed_at, block_count, note, status, thread_claimed_at, discord_thread_id'

type RequestRow = SideRow & {
  id: string
  window_start: string
  window_end: string
  map_count: number
  maps: string[] | null
  note: string | null
  time_crunch: string | null
  status: string
  accepted_offer_id: string | null
}
type OfferRow = SideRow & {
  id: string
  request_id: string
  proposed_at: string
  block_count: number | null
  note: string | null
  status: string
  thread_claimed_at: string | null
  discord_thread_id: string | null
}

/** How a request's sides are shown, and what the viewer may do with them. */
export type Sides = {
  /** The side a row belongs to: a player's row is their league team's once they have one. */
  team: (row: SideRow) => Team
  /** The side as it was stored, so a player's row keeps their own pickup side. */
  stored: (row: SideRow) => Team
  /** Absent for viewers who can't act at all. */
  manages?: (row: SideRow) => boolean
}

/** A bot thread opening call times out in seconds; a claim this old without a thread failed. */
const THREAD_FAILED_AFTER_MS = 60_000

function bookingThread(offer: OfferRow, now: Date): Pick<Booking, 'thread' | 'threadUrl'> {
  if (offer.discord_thread_id) {
    return { thread: 'ready', threadUrl: scrimThreadUrl(offer.discord_thread_id) }
  }
  if (!scrimThreadsEnabled()) return { thread: 'manual', threadUrl: null }
  const claimed = offer.thread_claimed_at ? +new Date(offer.thread_claimed_at) : null
  const failed = claimed !== null && +now - claimed > THREAD_FAILED_AFTER_MS
  return { thread: failed ? 'failed' : 'creating', threadUrl: null }
}

/** A request with the offers given (the caller decides which offers a viewer may see). */
export function toScrimRequest(
  row: RequestRow,
  offerRows: OfferRow[],
  sides: Sides,
  now = new Date()
): ScrimRequest | null {
  const poster = sides.team(row)
  // Two players who scrimmed each other and then joined the same team: keep the offer under the
  // player's own name, so the team isn't shown against itself.
  const offerTeam = (o: OfferRow) => {
    const team = sides.team(o)
    return team.id === poster.id ? sides.stored(o) : team
  }
  const offers = offerRows.map((o): Offer => ({
    id: o.id,
    team: offerTeam(o),
    proposed_at: new Date(o.proposed_at),
    chat: !!o.discord_thread_id || scrimThreadsEnabled() || (dev && o.note === '[test]'),
    block_count: o.block_count ?? undefined,
    note: o.note ?? '',
    status: o.status as Offer['status'],
    manage: sides.manages?.(o),
  }))
  const base = {
    id: row.id,
    team: poster,
    window_start: new Date(row.window_start),
    window_end: new Date(row.window_end),
    map_count: row.map_count,
    maps: row.maps ?? [],
    note: row.note ?? '',
    time_crunch: row.time_crunch ?? '',
    offers,
    manage: sides.manages?.(row),
  }
  if (row.status !== 'booked') {
    return { ...base, status: row.status as 'open' | 'withdrawn' | 'closed', booked: null }
  }
  const acceptedRow = offerRows.find((o) => o.id === row.accepted_offer_id)
  const accepted = offers.find((o) => o.id === row.accepted_offer_id)
  // A booked request cannot be represented without its accepted offer.
  if (!acceptedRow || !accepted) return null
  return {
    ...base,
    status: 'booked',
    booked: { offer: accepted, ...bookingThread(acceptedRow, now) },
  }
}

/** `storedSide` is the id the database has as the poster: a team, or the player who posted. */
export type LoadedScrim = ScrimRequest & { storedSide: string }

/** A request with all its offers, for deciding `side`'s move (teams carry only id and league). */
export async function loadScrim(id: string, side: Side): Promise<LoadedScrim> {
  if (!isUuid(id)) throw error(404, 'Scrim request not found.')
  const [{ data: row, error: e }, { data: offers, error: oe }] = await Promise.all([
    supabaseAdmin.from('scrim_requests').select(REQUEST_COLUMNS).eq('id', id).maybeSingle(),
    supabaseAdmin.from('scrim_offers').select(OFFER_COLUMNS).eq('request_id', id),
  ])
  if (e) throw error(500, 'Failed to load the scrim request.')
  if (oe) throw error(500, 'Failed to load the scrim offers.')
  if (!row) throw error(404, 'Scrim request not found.')
  const leagues = await leagueTeamsOf(profileIdsOf([row, ...(offers ?? [])]))
  const stub = (id: string, row: SideRow): Team => ({
    id,
    name: '',
    tag: null,
    logo_url: null,
    league: row.team_id ?? leagues.get(row.profile_id!) ?? null,
  })
  const request = toScrimRequest(row, offers ?? [], {
    team: (r) => stub(ownerOf(r, leagues), r),
    stored: (r) => stub(sideOf(r), r),
    manages: (r) => manages(side, r, leagues),
  })
  if (!request) throw error(404, 'Scrim request not found.')
  return { ...request, storedSide: sideOf(row) }
}

/** The offer's request id, so a move on an offer can load its request. */
export async function requestIdOfOffer(offerId: string): Promise<string> {
  if (!isUuid(offerId)) throw error(404, 'Offer not found.')
  const { data, error: e } = await supabaseAdmin
    .from('scrim_offers')
    .select('request_id')
    .eq('id', offerId)
    .maybeSingle()
  if (e) throw error(500, 'Failed to load the offer.')
  if (!data) throw error(404, 'Offer not found.')
  return data.request_id
}

/**
 * Write a move's effects in one transaction (scrim_apply_move). It refuses when the request
 * or an offer has moved on since `scrim` was loaded, so a stale move can't overwrite a newer
 * booking. False means that happened: the caller answers 409.
 */
export async function applyMove(
  scrim: ScrimRequest,
  effects: Effect[],
  cancelledBy: string | null = null
): Promise<boolean> {
  const { error: e } = await supabaseAdmin.rpc('scrim_apply_move', {
    p_request_id: scrim.id,
    p_expect_status: scrim.status,
    p_expect_offer: scrim.booked?.offer.id ?? null,
    p_effects: effects,
    p_cancel_by: cancelledBy,
  })
  if (e?.message?.includes('scrim_conflict')) return false
  // 23505: another offer from this side became pending first (one pending offer per side).
  if (e?.code === '23505') return false
  if (e) throw error(500, 'Failed to update the scrim.')
  return true
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Ids come from URLs and forms; check the shape before Postgres does, so bad input is a 404. */
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value)

const REFUSALS: Record<Refusal, [number, string]> = {
  closed: [409, 'This request is no longer open. Choose another request.'],
  elapsed: [409, 'That time has passed. Choose another time.'],
  'not-pending': [409, 'This offer is no longer pending.'],
  'not-found': [404, 'This request or offer no longer exists.'],
  forbidden: [404, 'This request or offer no longer exists.'],
  'own-request': [400, "You can't offer on your own request."],
  'same-team': [409, "You're on the same team, so you can't scrim each other."],
  unavailable: [400, 'Pick a 15-minute slot inside the window.'],
}
export const refusal = (reason: Refusal, overrides: Partial<Record<Refusal, string>> = {}) => ({
  status: REFUSALS[reason][0],
  message: overrides[reason] ?? REFUSALS[reason][1],
})
