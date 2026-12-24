// The scrim board: server data plus the captain's actions. Each action applies locally at
// once for instant feedback, but only reports success after the server confirms; a refusal
// sets `board.error` and the reload replaces local state with the database's.
/* eslint-disable svelte/prefer-svelte-reactivity -- Dates here are never mutated */
import { deserialize } from '$app/forms'
import { refreshAll } from '$app/navigation'
import * as lifecycle from '#lib/scrims/lifecycle.ts'
import {
  isBooked,
  type BookedRequest,
  type Offer,
  type ScrimRequest,
  type Team,
} from '#lib/scrims/rules.ts'
import { MAX_OPEN_REQUESTS } from '#lib/scrims/input.ts'
import { SvelteMap } from 'svelte/reactivity'

export type BoardData = {
  me: Team
  requests: ScrimRequest[]
  sent: { requestId: string; offer: Offer }[]
}

export function createBoard(initial: BoardData) {
  const board = $state({
    ...initial,
    error: null as string | null,
    pending: null as string | null,
    // True when localStorage refused a draft read/write; the board tells the captain
    // drafts will not survive a reload instead of failing silently.
    draftsBlocked: false,
  })
  const find = (rid: string) => board.requests.find((r) => r.id === rid)!
  // Offer drafts survive a reload, scoped to this captain so a shared browser can't leak them.
  const draftsKey = `scrim-offer-drafts:${initial.me.id}`
  function loadDrafts() {
    const drafts = new SvelteMap<string, { time: number | null; note: string }>()
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(draftsKey)
      if (!raw) return drafts
      for (const [rid, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
        const d = v as { time?: unknown; note?: unknown }
        if (typeof d?.note === 'string')
          drafts.set(rid, { time: typeof d.time === 'number' ? d.time : null, note: d.note })
      }
    } catch {
      // Blocked or corrupt storage: start with no drafts rather than fail the board.
      board.draftsBlocked = true
    }
    return drafts
  }
  const offerDrafts = loadDrafts()
  function persistOfferDrafts() {
    try {
      if (typeof localStorage !== 'undefined')
        localStorage.setItem(draftsKey, JSON.stringify(Object.fromEntries(offerDrafts)))
    } catch {
      // Same deal as loadDrafts: in-memory drafts still work for the session.
      board.draftsBlocked = true
    }
  }

  async function send(action: string, fields: Record<string, string | string[]>): Promise<boolean> {
    const body = new FormData()
    for (const [k, v] of Object.entries(fields))
      for (const value of [v].flat()) body.append(k, value)
    let message: string | null = null
    board.error = null // so a repeat of the same error still changes state
    board.pending = action
    try {
      const res = await fetch(`?/${action}`, {
        method: 'POST',
        body,
        headers: { 'x-sveltekit-action': 'true' },
      })
      const result = deserialize(await res.text())
      if (result.type === 'failure')
        message = String(result.data?.error ?? 'Unable to save your change. Try again.')
      else if (result.type === 'error')
        message = result.error?.message ?? 'Unable to save your change. Try again.'
    } catch {
      message = 'Couldn’t reach the server. Nothing was saved — reconnect and try again.'
    }
    board.error = message
    await refreshAll()
    board.pending = null
    return !message
  }

  /** Show a transition's result at once; false if the lifecycle refused it. */
  function apply(result: lifecycle.Transition) {
    if (!result.ok) return false
    const { next } = result
    board.requests[board.requests.findIndex((r) => r.id === next.id)] = next
    // `sent` points at offers by identity; repoint it at the new copies.
    board.sent = board.sent.map((s) => ({
      requestId: s.requestId,
      offer:
        s.requestId === next.id
          ? (next.offers.find((o) => o.id === s.offer.id) ?? s.offer)
          : s.offer,
    }))
    return true
  }

  return {
    board,
    offerDrafts,
    persistOfferDrafts,
    /** Replace local state with fresh server data. */
    sync(data: BoardData) {
      board.me = data.me
      board.requests = data.requests
      board.sent = data.sent
    },
    get open() {
      return board.requests
        .filter((r) => r.status === 'open' && r.window_end > new Date())
        .sort((a, b) => +a.window_start - +b.window_start)
    },
    get mine() {
      return board.requests.filter(
        (r) => r.team.id === board.me.id && r.status === 'open' && r.window_end > new Date()
      )
    },
    get bookings() {
      return board.requests.filter(
        (r): r is BookedRequest =>
          isBooked(r) && (r.team.id === board.me.id || r.booked.offer.team.id === board.me.id)
      )
    },
    async sendOffer(rid: string, proposed_at: Date, note = '', blocks?: number) {
      const request = find(rid)
      // An offer with no length (made before offers had one) runs the request's full map count.
      const block_count = blocks ?? request.map_count
      const refusal = lifecycle.checkOffer(
        request,
        board.me.id,
        proposed_at,
        new Date(),
        block_count,
        board.me.league
      )
      if (refusal)
        return refusal === 'closed' || refusal === 'elapsed' || refusal === 'same-team'
          ? refusal
          : 'unavailable'

      const offer: Offer = {
        id: `pending-${+proposed_at}`,
        team: board.me,
        proposed_at,
        block_count,
        note,
        status: 'pending',
      }
      request.offers.push(offer)
      board.sent.push({ requestId: rid, offer })
      const ok = await send('offer', {
        request_id: rid,
        proposed_at: proposed_at.toISOString(),
        block_count: String(block_count),
        note,
      })
      if (!ok) {
        request.offers = request.offers.filter((o) => o.id !== offer.id)
        board.sent = board.sent.filter((s) => s.offer.id !== offer.id)
        return 'failed'
      }
      return 'sent'
    },
    async accept(rid: string, oid: string) {
      if (!apply(lifecycle.accept(find(rid), oid, board.me.id, new Date()))) return false
      return send('accept', { offer_id: oid })
    },
    async decline(rid: string, oid: string) {
      if (!apply(lifecycle.decline(find(rid), oid, board.me.id))) return false
      return send('decline', { offer_id: oid })
    },
    async undoDecline(rid: string, oid: string) {
      if (!apply(lifecycle.undoDecline(find(rid), oid, board.me.id, new Date()))) return false
      return send('undoDecline', { offer_id: oid })
    },
    async withdrawOffer(rid: string, oid: string) {
      if (!apply(lifecycle.withdrawOffer(find(rid), oid, board.me.id))) return false
      board.sent = board.sent.filter((s) => s.offer.id !== oid)
      return send('withdrawOffer', { offer_id: oid })
    },
    async withdraw(rid: string) {
      if (!apply(lifecycle.withdraw(find(rid), board.me.id))) return false
      return send('withdraw', { request_id: rid })
    },
    async cancel(rid: string) {
      if (!apply(lifecycle.cancel(find(rid), board.me.id, new Date()))) return false
      return send('cancel', { request_id: rid })
    },
    async post(input: {
      start: Date
      end: Date
      map_count: number
      maps: string[]
      note: string
      time_crunch: string
    }) {
      board.requests.push({
        id: `pending-${+input.start}`,
        team: board.me,
        window_start: input.start,
        window_end: input.end,
        map_count: input.map_count,
        maps: input.maps,
        note: input.note,
        time_crunch: input.time_crunch,
        status: 'open',
        offers: [],
        booked: null,
      })
      return send('post', {
        window_start: input.start.toISOString(),
        window_end: input.end.toISOString(),
        map_count: String(input.map_count),
        maps: input.maps,
        note: input.note,
        time_crunch: input.time_crunch,
      })
    },
    /** Save new details for one of my open requests; the reload brings any declined offers. */
    async edit(
      rid: string,
      input: {
        start: Date
        end: Date
        map_count: number
        maps: string[]
        note: string
        time_crunch: string
      }
    ) {
      return send('edit', {
        request_id: rid,
        window_start: input.start.toISOString(),
        window_end: input.end.toISOString(),
        map_count: String(input.map_count),
        maps: input.maps,
        note: input.note,
        time_crunch: input.time_crunch,
      })
    },
    get canPost() {
      return this.mine.length < MAX_OPEN_REQUESTS
    },
  }
}

export type Board = ReturnType<typeof createBoard>
