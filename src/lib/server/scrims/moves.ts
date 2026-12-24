// Runs one lifecycle move for a side and writes it. The site's form actions and the
// Discord thread buttons both come through here, so a move behaves the same in either place.
import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import * as lifecycle from '#lib/scrims/lifecycle.ts'
import type { Refusal } from '#lib/scrims/lifecycle.ts'
import { applyMove, loadScrim, refusal, requestIdOfOffer } from './store'
import type { ScrimRequest } from '#lib/scrims/rules.ts'
import type { Side } from './sides'

export type Move =
  | { kind: 'withdraw'; requestId: string }
  /** `offerId`, when given, is the booking being cancelled: refused if the request has moved on. */
  | { kind: 'cancel'; requestId: string; offerId?: string }
  | { kind: 'accept' | 'decline' | 'undoDecline' | 'withdrawOffer'; offerId: string }

export type MoveResult =
  { ok: true } | { ok: false; status: number; message: string; reason: Refusal | 'conflict' }

const CANCEL_MESSAGES = {
  elapsed: 'This scrim has already started and can no longer be cancelled.',
  'not-found': 'Booked scrim not found.',
  forbidden: 'Booked scrim not found.',
}

export async function makeMove(side: Side, move: Move, now = new Date()): Promise<MoveResult> {
  // Site buttons and Discord buttons both come through here, so this one limit covers both.
  await enforceRateLimit(`scrim-move:${side.profileId}`, {
    limit: 30,
    windowMs: 60_000,
    message: 'Too many scrim moves. Wait a moment and try again.',
  })
  const scrim = await loadScrim(
    'requestId' in move ? move.requestId : await requestIdOfOffer(move.offerId)
  )
  const actor = actorFor(side, scrim, 'offerId' in move ? move.offerId : undefined)
  switch (move.kind) {
    case 'withdraw':
      return write(scrim, lifecycle.withdraw(scrim, actor))
    case 'withdrawOffer':
      return write(scrim, lifecycle.withdrawOffer(scrim, move.offerId, actor))
    case 'decline':
      return write(scrim, lifecycle.decline(scrim, move.offerId, actor))
    case 'undoDecline':
      return write(scrim, lifecycle.undoDecline(scrim, move.offerId, actor, now))
    case 'cancel': {
      if (move.offerId && scrim.booked?.offer.id !== move.offerId)
        return refused('not-found', CANCEL_MESSAGES)
      return write(scrim, lifecycle.cancel(scrim, actor, now), CANCEL_MESSAGES, side.profileId)
    }
    case 'accept': {
      // The lifecycle decides; the RPC then books atomically (it holds the row lock).
      const verdict = lifecycle.accept(scrim, move.offerId, actor, now)
      if (!verdict.ok) return refused(verdict.reason)
      const { data: booked, error: e } = await supabaseAdmin.rpc('accept_scrim_offer', {
        p_offer_id: move.offerId,
      })
      if (e) throw error(500, 'Failed to accept the offer.')
      if (!booked)
        return conflict('This scrim can no longer be booked. The offer was withdrawn or expired.')
      return { ok: true }
    }
  }
}

/**
 * Who `side` acts as on this scrim. A captain acts for their team, but a request or offer they
 * made earlier as their own pickup side (before captaining) is still theirs to answer, withdraw
 * or cancel, so on those rows they act as their profile.
 */
export function actorFor(side: Side, scrim: ScrimRequest, offerId?: string): string {
  if (side.column !== 'team_id') return side.id
  const offer = offerId ? scrim.offers.find((o) => o.id === offerId) : scrim.booked?.offer
  if (scrim.team.id === side.id || offer?.team.id === side.id) return side.id
  if (scrim.team.id === side.profileId || offer?.team.id === side.profileId) return side.profileId
  return side.id
}

function refused(reason: Refusal, overrides: Partial<Record<Refusal, string>> = {}): MoveResult {
  return { ok: false, reason, ...refusal(reason, overrides) }
}

const conflict = (message: string): MoveResult => ({
  ok: false,
  reason: 'conflict',
  status: 409,
  message,
})

async function write(
  scrim: ScrimRequest,
  result: lifecycle.Transition,
  overrides: Partial<Record<Refusal, string>> = {},
  cancelledBy: string | null = null
): Promise<MoveResult> {
  if (!result.ok) return refused(result.reason, overrides)
  if (!(await applyMove(scrim, result.effects, cancelledBy)))
    return conflict('This changed while you were looking. Try again.')
  return { ok: true }
}
