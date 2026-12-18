// The scrim lifecycle: every move a request or offer can make, who may make it, and when.
// Pure: the optimistic board and the server actions both call these, so the rules live here once.
// accept_scrim_offer (SQL) does the same accept atomically; keep its checks in step with `accept`.
import { availableBlocks, sameLeagueTeam, slots, type Offer, type ScrimRequest } from './rules'

export type Refusal =
  | 'closed' // request no longer open (booked, withdrawn, or window over)
  | 'elapsed' // the offered or scheduled time has passed
  | 'not-pending'
  | 'not-found'
  | 'forbidden' // wrong team for this move
  | 'own-request'
  | 'same-team' // both sides play for the same league team
  | 'unavailable' // not a half-hour slot inside the window

/** One row change the server must make; `from` guards against a concurrent change. */
export type Effect =
  | { kind: 'request'; id: string; from: ScrimRequest['status']; to: ScrimRequest['status'] }
  | { kind: 'offer'; id: string; from: Offer['status']; to: Offer['status'] | 'withdrawn' }

export type Transition =
  | { ok: true; next: ScrimRequest; effects: Effect[] }
  | { ok: false; reason: Refusal }

const refuse = (reason: Refusal) => ({ ok: false, reason }) as const
const isOpen = (r: ScrimRequest, now: Date) => r.status === 'open' && r.window_end > now
const setOffers = (r: ScrimRequest, to: (o: Offer) => Offer['status']) =>
  r.offers.map((o): Offer => ({ ...o, status: o.status === 'pending' ? to(o) : o.status }))
const pendingEffects = (r: ScrimRequest, to: (o: Offer) => Offer['status']): Effect[] =>
  r.offers
    .filter((o) => o.status === 'pending')
    .map((o) => ({ kind: 'offer', id: o.id, from: 'pending', to: to(o) }))

/** The poster accepts a pending offer: the request books, every other pending offer is declined. */
export function accept(r: ScrimRequest, offerId: string, actor: string, now: Date): Transition {
  if (r.team.id !== actor) return refuse('forbidden')
  const offer = r.offers.find((o) => o.id === offerId)
  if (!offer) return refuse('not-found')
  if (!isOpen(r, now)) return refuse('closed')
  if (offer.status !== 'pending') return refuse('not-pending')
  if (offer.proposed_at <= now) return refuse('elapsed')
  // An offer sent before teams were set may now come from the poster's own teammate.
  if (sameLeagueTeam(r.team, offer.team)) return refuse('same-team')
  const to = (o: Offer) => (o.id === offerId ? 'accepted' : 'declined')
  const offers = setOffers(r, to)
  return {
    ok: true,
    next: {
      ...r,
      status: 'booked',
      offers,
      booked: { offer: offers.find((o) => o.id === offerId)!, thread: 'creating', threadUrl: null },
    },
    effects: [{ kind: 'request', id: r.id, from: 'open', to: 'booked' }, ...pendingEffects(r, to)],
  }
}

export function decline(r: ScrimRequest, offerId: string, actor: string): Transition {
  if (r.team.id !== actor) return refuse('forbidden')
  const offer = r.offers.find((o) => o.id === offerId)
  if (!offer) return refuse('not-found')
  if (offer.status !== 'pending') return refuse('not-pending')
  const to = (o: Offer) => (o.id === offerId ? 'declined' : o.status)
  return {
    ok: true,
    next: { ...r, offers: setOffers(r, to) },
    effects: [{ kind: 'offer', id: offerId, from: 'pending', to: 'declined' }],
  }
}

/**
 * The poster undoes a decline: the offer becomes pending again while the request is still
 * open and the offered time is still ahead. Refused once the request has booked or closed,
 * the time has passed, or that team has already re-offered (one pending offer per team).
 */
export function undoDecline(
  r: ScrimRequest,
  offerId: string,
  actor: string,
  now: Date
): Transition {
  if (r.team.id !== actor) return refuse('forbidden')
  const offer = r.offers.find((o) => o.id === offerId)
  if (!offer) return refuse('not-found')
  if (!isOpen(r, now)) return refuse('closed')
  if (offer.status !== 'declined') return refuse('not-pending')
  if (offer.proposed_at <= now) return refuse('elapsed')
  if (
    r.offers.some((o) => o.id !== offerId && o.team.id === offer.team.id && o.status === 'pending')
  )
    return refuse('not-pending')
  return {
    ok: true,
    next: {
      ...r,
      offers: r.offers.map((o): Offer => (o.id === offerId ? { ...o, status: 'pending' } : o)),
    },
    effects: [{ kind: 'offer', id: offerId, from: 'declined', to: 'pending' }],
  }
}

/** The poster takes the request down; its pending offers are declined. */
export function withdraw(r: ScrimRequest, actor: string): Transition {
  if (r.team.id !== actor) return refuse('forbidden')
  if (r.status !== 'open') return refuse('closed')
  const to = () => 'declined' as const
  return {
    ok: true,
    next: { ...r, status: 'withdrawn', offers: setOffers(r, to) },
    effects: [
      { kind: 'request', id: r.id, from: 'open', to: 'withdrawn' },
      ...pendingEffects(r, to),
    ],
  }
}

/** The offering team takes its pending offer back; it leaves the request's offers. */
export function withdrawOffer(r: ScrimRequest, offerId: string, actor: string): Transition {
  const offer = r.offers.find((o) => o.id === offerId)
  if (!offer) return refuse('not-found')
  if (offer.team.id !== actor) return refuse('forbidden')
  if (offer.status !== 'pending') return refuse('not-pending')
  return {
    ok: true,
    next: { ...r, offers: r.offers.filter((o) => o.id !== offerId) },
    effects: [{ kind: 'offer', id: offerId, from: 'pending', to: 'withdrawn' }],
  }
}

/** Either team cancels a booked scrim before it starts: reopen while the window runs, else close. */
export function cancel(r: ScrimRequest, actor: string, now: Date): Transition {
  if (r.status !== 'booked' || !r.booked) return refuse('not-found')
  const { offer } = r.booked
  if (r.team.id !== actor && offer.team.id !== actor) return refuse('forbidden')
  if (offer.proposed_at <= now) return refuse('elapsed')
  const to = r.window_end > now ? 'open' : 'closed'
  return {
    ok: true,
    next: {
      ...r,
      status: to,
      booked: null,
      offers: r.offers.map((o): Offer => (o.id === offer.id ? { ...o, status: 'cancelled' } : o)),
    },
    effects: [
      { kind: 'request', id: r.id, from: 'booked', to },
      { kind: 'offer', id: offer.id, from: 'accepted', to: 'cancelled' },
    ],
  }
}

/**
 * Whether `actor` may send an offer at `at`; the caller builds the offer itself. `league` is
 * the league team the actor plays for (see `Team.league`), so teammates can't offer each other.
 */
export function checkOffer(
  r: ScrimRequest,
  actor: string,
  at: Date,
  now: Date,
  blocks?: number,
  league?: string | null
): Refusal | null {
  if (r.team.id === actor) return 'own-request'
  if (league && r.team.league === league) return 'same-team'
  if (!isOpen(r, now)) return 'closed'
  if (at <= now) return 'elapsed'
  if (
    blocks !== undefined &&
    (!Number.isInteger(blocks) || blocks < 1 || blocks > availableBlocks(r, at))
  )
    return 'unavailable'
  if (!slots(r, now).some((slot) => +slot === +at)) return 'unavailable'
  return null
}

// What the UI asks before showing a button: the poster's view of whether the move would go through.
export const canBookOffer = (r: ScrimRequest, o: Offer, now: Date) =>
  accept(r, o.id, r.team.id, now).ok
export const canUndoDecline = (r: ScrimRequest, o: Offer, now: Date) =>
  undoDecline(r, o.id, r.team.id, now).ok
export const canCancelScrim = (r: ScrimRequest, now: Date) => cancel(r, r.team.id, now).ok
