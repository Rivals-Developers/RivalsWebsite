import { describe, expect, it } from 'vitest'
import {
  accept,
  cancel,
  canBookOffer,
  canCancelScrim,
  checkOffer,
  decline,
  undoDecline,
  withdraw,
  withdrawOffer,
  type Transition,
} from './lifecycle'
import type { Offer, ScrimRequest, Team } from './rules'

const T = (hhmm: string) => new Date(`2026-12-09T${hhmm}:00.000Z`)
const mk = (id: string): Team => ({ id, name: id, tag: null, logo_url: null })
const poster = mk('poster')
const rival = mk('rival')
const third = mk('third')
const now = T('18:00')

const offer = (
  id: string,
  at: string,
  team = rival,
  status: Offer['status'] = 'pending'
): Offer => ({
  id,
  team,
  proposed_at: T(at),
  note: '',
  status,
})
const request = (extra: Partial<ScrimRequest> = {}): ScrimRequest =>
  ({
    id: 'r',
    team: poster,
    window_start: T('17:00'),
    window_end: T('22:00'),
    map_count: 2,
    maps: [],
    note: '',
    status: 'open',
    offers: [],
    booked: null,
    ...extra,
  }) as ScrimRequest
const booked = (at = '20:00', windowEnd = '22:00') => {
  const o = offer('o1', at, rival, 'accepted')
  return request({
    status: 'booked',
    window_end: T(windowEnd),
    offers: [o],
    booked: { offer: o, thread: 'ready', threadUrl: null },
  })
}
const ok = (t: Transition) => {
  if (!t.ok) throw new Error(`refused: ${t.reason}`)
  return t
}
const reason = (t: Transition) => (t.ok ? null : t.reason)

describe('accept', () => {
  const r = request({
    offers: [
      offer('o1', '19:00'),
      offer('o2', '20:00', third),
      offer('o3', '21:00', third, 'declined'),
    ],
  })

  it('books the offer and declines the other pending ones', () => {
    const { next, effects } = ok(accept(r, 'o1', 'poster', now))
    expect(next.status).toBe('booked')
    expect(next.booked?.offer.id).toBe('o1')
    expect(next.offers.map((o) => o.status)).toEqual(['accepted', 'declined', 'declined'])
    expect(effects).toEqual([
      { kind: 'request', id: 'r', from: 'open', to: 'booked' },
      { kind: 'offer', id: 'o1', from: 'pending', to: 'accepted' },
      { kind: 'offer', id: 'o2', from: 'pending', to: 'declined' },
    ])
  })

  it('leaves its input untouched', () => {
    accept(r, 'o1', 'poster', now)
    expect(r.status).toBe('open')
    expect(r.offers[0].status).toBe('pending')
  })

  it.each([
    ['only the poster may accept', r, 'o1', 'rival', 'forbidden'],
    ['the offer is unknown', r, 'nope', 'poster', 'not-found'],
    ['the offer was already declined', r, 'o3', 'poster', 'not-pending'],
    ['the request is booked', booked(), 'o1', 'poster', 'closed'],
    [
      'the window has ended',
      request({ window_end: T('17:59'), offers: r.offers }),
      'o1',
      'poster',
      'closed',
    ],
    [
      'the offered time has passed',
      request({ offers: [offer('o1', '17:30')] }),
      'o1',
      'poster',
      'elapsed',
    ],
  ] as const)('refuses when %s', (_, req, id, actor, why) => {
    expect(reason(accept(req, id, actor, now))).toBe(why)
  })

  it('canBookOffer agrees with accept', () => {
    expect(canBookOffer(r, r.offers[0], now)).toBe(true)
    expect(canBookOffer(r, r.offers[0], T('19:00'))).toBe(false)
  })
})

describe('decline', () => {
  const r = request({ offers: [offer('o1', '19:00'), offer('o2', '20:00', third)] })
  it('declines just that offer', () => {
    const { next } = ok(decline(r, 'o1', 'poster'))
    expect(next.offers.map((o) => o.status)).toEqual(['declined', 'pending'])
  })
  it('is the poster only', () => expect(reason(decline(r, 'o1', 'rival'))).toBe('forbidden'))
})

describe('undoDecline', () => {
  const r = request({
    offers: [offer('o1', '19:00', rival, 'declined'), offer('o2', '20:00', third)],
  })
  it('makes a declined offer pending again', () => {
    const { next, effects } = ok(undoDecline(r, 'o1', 'poster', now))
    expect(next.offers.map((o) => o.status)).toEqual(['pending', 'pending'])
    expect(effects).toEqual([{ kind: 'offer', id: 'o1', from: 'declined', to: 'pending' }])
  })
  it('is the poster only', () =>
    expect(reason(undoDecline(r, 'o1', 'rival', now))).toBe('forbidden'))
  it('refuses a pending offer', () =>
    expect(reason(undoDecline(r, 'o2', 'poster', now))).toBe('not-pending'))
  it('refuses once the offered time has passed', () =>
    expect(reason(undoDecline(r, 'o1', 'poster', T('19:30')))).toBe('elapsed'))
  it('refuses when that team already has a pending offer', () => {
    const again = request({
      offers: [offer('o1', '19:00', rival, 'declined'), offer('o9', '20:00', rival)],
    })
    expect(reason(undoDecline(again, 'o1', 'poster', now))).toBe('not-pending')
  })
  it('refuses on a booked request (declined by the booking, not by hand)', () => {
    const b = booked()
    b.offers.push(offer('o2', '21:00', third, 'declined'))
    expect(reason(undoDecline(b, 'o2', 'poster', now))).toBe('closed')
  })
})

describe('withdraw', () => {
  const r = request({ offers: [offer('o1', '19:00'), offer('o2', '20:00', third, 'declined')] })
  it('closes the request and declines pending offers', () => {
    const { next, effects } = ok(withdraw(r, 'poster'))
    expect(next.status).toBe('withdrawn')
    expect(effects.map((e) => `${e.kind}:${e.to}`)).toEqual(['request:withdrawn', 'offer:declined'])
  })
  it('refuses a booked request', () => expect(reason(withdraw(booked(), 'poster'))).toBe('closed'))
})

describe('withdrawOffer', () => {
  const r = request({ offers: [offer('o1', '19:00')] })
  it('removes my pending offer', () => {
    expect(ok(withdrawOffer(r, 'o1', 'rival')).next.offers).toEqual([])
  })
  it("refuses someone else's offer", () => {
    expect(reason(withdrawOffer(r, 'o1', 'third'))).toBe('forbidden')
  })
})

describe('cancel', () => {
  it('reopens a scrim whose window is still running', () => {
    const { next, effects } = ok(cancel(booked(), 'poster', now))
    expect(next.status).toBe('open')
    expect(next.booked).toBeNull()
    expect(next.offers[0].status).toBe('cancelled')
    expect(effects).toEqual([
      { kind: 'request', id: 'r', from: 'booked', to: 'open' },
      { kind: 'offer', id: 'o1', from: 'accepted', to: 'cancelled' },
    ])
  })
  it('closes it when the window is over', () => {
    expect(ok(cancel(booked('19:00', '17:30'), 'poster', now)).next.status).toBe('closed')
  })
  it('lets either team cancel, nobody else', () => {
    expect(cancel(booked(), 'rival', now).ok).toBe(true)
    expect(reason(cancel(booked(), 'third', now))).toBe('forbidden')
  })
  it('refuses a scrim that has started or was never booked', () => {
    expect(reason(cancel(booked('17:30'), 'poster', now))).toBe('elapsed')
    expect(reason(cancel(request(), 'poster', now))).toBe('not-found')
    expect(canCancelScrim(booked(), now)).toBe(true)
    expect(canCancelScrim(booked('17:30'), now)).toBe(false)
  })
})

describe('checkOffer', () => {
  const r = request()
  it('allows a 15-minute slot inside the window', () => {
    expect(checkOffer(r, 'rival', T('19:30'), now, 1)).toBeNull()
    expect(checkOffer(r, 'rival', T('19:15'), now, 1)).toBeNull()
  })
  it.each([
    ['my own request', 'poster', '19:30', 'own-request'],
    ['a past time', 'rival', '17:30', 'elapsed'],
    ['the end of the window', 'rival', '22:00', 'unavailable'],
    ['an off-slot time', 'rival', '19:10', 'unavailable'],
    ['an hour that runs past the window', 'rival', '21:30', 'unavailable'],
  ] as const)('refuses %s', (_, actor, at, why) => {
    expect(checkOffer(r, actor, T(at), now, 1)).toBe(why)
  })
})

describe('same league team', () => {
  // A captain's team and one of its players on their pickup side, once teams are set.
  const captainTeam: Team = { ...mk('team-a'), league: 'team-a' }
  const player: Team = { ...mk('player'), league: 'team-a' }
  const teammate: Team = { ...mk('teammate'), league: 'team-a' }
  const outsider: Team = { ...mk('outsider'), league: 'team-b' }
  const freeAgent: Team = { ...mk('free'), league: null }

  it.each([
    ['a player offering on their captain’s request', captainTeam, player],
    ['the captain offering on a player’s request', player, captainTeam],
    ['two teammates on pickup sides', player, teammate],
  ])('refuses to book %s', (_, posterTeam, offerTeam) => {
    const r = request({ team: posterTeam, offers: [offer('o1', '19:00', offerTeam)] })
    expect(reason(accept(r, 'o1', posterTeam.id, now))).toBe('same-team')
    expect(canBookOffer(r, r.offers[0], now)).toBe(false)
  })

  it.each([
    ['another team', outsider],
    ['a player on no team', freeAgent],
    ['a side whose team is unknown', rival],
  ])('still books %s', (_, offerTeam) => {
    const r = request({ team: player, offers: [offer('o1', '19:00', offerTeam)] })
    expect(accept(r, 'o1', 'player', now).ok).toBe(true)
  })

  it('refuses an offer on my own team’s request', () => {
    const r = request({ team: player })
    expect(checkOffer(r, 'captain', T('19:30'), now, 1, 'team-a')).toBe('same-team')
    expect(checkOffer(r, 'outsider', T('19:30'), now, 1, 'team-b')).toBeNull()
    expect(checkOffer(r, 'free', T('19:30'), now, 1, null)).toBeNull()
  })
})
