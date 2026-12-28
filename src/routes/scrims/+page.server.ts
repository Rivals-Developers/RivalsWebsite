// Scrim finder board and actions. See docs/scrim-finder-design.md.
import { scrimsEnabled } from '#lib/scrims/enabled.ts'
import { dev } from '$app/env'
import { error, fail, type Actions } from '@sveltejs/kit'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { MAX_OPEN_REQUESTS, parseEdit, parseOffer, parsePost } from '#lib/scrims/input.ts'
import * as lifecycle from '#lib/scrims/lifecycle.ts'
import { loadScrimBoard } from '#lib/server/scrims/board.ts'
import { loadScrim, refusal } from '#lib/server/scrims/store.ts'
import { leagueTeamOf, sideForProfile, type Side } from '#lib/server/scrims/sides.ts'
import { actorFor, makeMove, type Move } from '#lib/server/scrims/moves.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { previewConfig, sendTestPreview } from '#lib/server/scrims/test-preview.ts'
import { kickScrimSync, refreshRequestAnnouncement } from '#lib/server/scrims/discord.ts'
import { getValorantMapList } from '#lib/server/valorant/maps.ts'
import { findOwnOverlap, overlapMessage } from '#lib/server/scrims/overlap.ts'
import { loadScrimMapOptions } from '#lib/server/scrims/maps.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!scrimsEnabled()) throw error(404)
  const { user } = locals
  const [data, maps] = await Promise.all([
    loadScrimBoard(user, new Date()),
    getValorantMapList().catch(() => []),
  ])
  // Map name (lowercase) -> wide list-view art, for map strips on the cards.
  const art = Object.fromEntries(maps.map((m) => [m.displayName.toLowerCase(), m.listViewIcon]))

  return { ...data, art, signedIn: !!user }
}

/** The side the signed-in user acts as; 401 signed out, 403 restricted. */
async function requireSide(user: App.Locals['user']): Promise<Side> {
  const side = await sideForProfile(await requireProfile(user))
  if (!side) throw error(403, 'Your account is restricted and cannot participate.')
  return side
}

/** On a team without speaking for it, so what they run into may be a teammate's. */
const isTeamPlayer = async (side: Side) =>
  side.column === 'profile_id' && (await leagueTeamOf(side)) !== null

/** Run a move for the signed-in user: a form failure, or `done` and a Discord sync. */
async function act<T>({ locals, url }: { locals: App.Locals; url: URL }, move: Move, done: T) {
  const result = await makeMove(await requireSide(locals.user), move)
  if (!result.ok) return fail(result.status, { error: result.message })
  kickScrimSync(url.origin)
  return done
}

const formId = async (request: Request, key: string) =>
  String((await request.formData()).get(key) ?? '')

export const actions = {
  post: async ({ request, locals, url }) => {
    if (!scrimsEnabled()) throw error(404)
    const side = await requireSide(locals.user)
    const allowedMaps = (await loadScrimMapOptions()).map((m) => m.name)
    const parsed = parsePost(await request.formData(), new Date(), allowedMaps)
    if (!parsed.ok) return fail(400, { error: parsed.error })

    await enforceRateLimit(`scrim-post:${side.profileId}`, {
      limit: 10,
      windowMs: 10 * 60_000,
      message: 'Too many scrim posts. Try again in a few minutes.',
    })

    const v = parsed.value
    const overlap = await findOwnOverlap(side, v.window_start, v.window_end, new Date())
    if (overlap) return fail(409, { error: overlapMessage(overlap, await isTeamPlayer(side)) })

    // The cap is checked and the row inserted under one lock, so parallel posts can't pass it.
    const { error: e } = await supabaseAdmin.rpc('scrim_add_request', {
      p_team_id: side.column === 'team_id' ? side.id : null,
      p_profile_id: side.column === 'profile_id' ? side.id : null,
      p_created_by: side.profileId,
      p_window_start: v.window_start.toISOString(),
      p_window_end: v.window_end.toISOString(),
      p_map_count: v.map_count,
      p_maps: v.maps,
      p_note: v.note || null,
      p_time_crunch: v.time_crunch || null,
      p_cap: MAX_OPEN_REQUESTS,
    })
    if (e?.message?.includes('scrim_cap'))
      return fail(400, {
        error: `You already have ${MAX_OPEN_REQUESTS} open requests. Withdraw one to post again.`,
      })
    if (e) throw error(500, 'Failed to post the scrim request.')
    kickScrimSync(url.origin)
    return { posted: true }
  },

  offer: async ({ request, locals, url }) => {
    if (!scrimsEnabled()) throw error(404)
    const side = await requireSide(locals.user)
    const parsed = parseOffer(await request.formData())
    if (!parsed.ok) return fail(400, { error: parsed.error })
    const target = await loadScrim(parsed.value.request_id, side)
    const league = await leagueTeamOf(side)
    const reason = lifecycle.checkOffer(
      target,
      actorFor(side, target),
      parsed.value.proposed_at,
      new Date(),
      parsed.value.block_count,
      // A pickup player can't offer on their own league team's request, nor a captain on a player's.
      league
    )
    if (reason) {
      const { status, message } = refusal(reason)
      return fail(status, { error: message })
    }
    // The database allows one pending offer per stored side; a team shares its players' offers.
    if (league && target.offers.some((o) => o.status === 'pending' && o.team.id === league))
      return fail(409, { error: 'Your team already has an offer on this request.' })

    await enforceRateLimit(`scrim-offer:${side.profileId}`, {
      limit: 12,
      windowMs: 10 * 60_000,
      message: 'Too many scrim offers. Try again in a few minutes.',
    })

    const previewId =
      dev &&
      parsed.value.note === '[test]' &&
      ['localhost', '127.0.0.1'].includes(url.hostname) &&
      previewConfig()
        ? crypto.randomUUID()
        : null
    // Locks the request and insists it is still open, so an offer can't land on one that just booked.
    const { error: e } = await supabaseAdmin.rpc('scrim_add_offer', {
      p_request_id: target.id,
      p_team_id: side.column === 'team_id' ? side.id : null,
      p_profile_id: side.column === 'profile_id' ? side.id : null,
      p_created_by: side.profileId,
      p_proposed_at: parsed.value.proposed_at.toISOString(),
      p_block_count: parsed.value.block_count,
      p_note: parsed.value.note || null,
      p_id: previewId,
    })
    // 23505: the one-pending-offer-per-side unique index.
    if (e?.code === '23505')
      return fail(409, { error: 'You already have an offer on this request.' })
    if (e?.message?.includes('scrim_conflict')) {
      const closed = refusal('closed')
      return fail(closed.status, { error: closed.message })
    }
    if (e) throw error(500, 'Failed to send the offer.')
    if (previewId) {
      inBackground('scrim preview', () =>
        sendTestPreview(
          previewId,
          side.profileId,
          parsed.value.proposed_at,
          parsed.value.block_count
        )
      )
    } else kickScrimSync(url.origin)
    return { offered: true }
  },

  edit: async ({ request, locals, url }) => {
    if (!scrimsEnabled()) throw error(404)
    const side = await requireSide(locals.user)
    const allowedMaps = (await loadScrimMapOptions()).map((m) => m.name)
    const parsed = parseEdit(await request.formData(), new Date(), allowedMaps)
    if (!parsed.ok) return fail(400, { error: parsed.error })
    const v = parsed.value

    await enforceRateLimit(`scrim-post:${side.profileId}`, {
      limit: 10,
      windowMs: 10 * 60_000,
      message: 'Too many scrim changes. Try again in a few minutes.',
    })

    const scrim = await loadScrim(v.request_id, side)
    if (!scrim.manage) {
      const { status, message } = refusal('forbidden')
      return fail(status, { error: message })
    }
    const overlap = await findOwnOverlap(side, v.window_start, v.window_end, new Date(), scrim.id)
    if (overlap) return fail(409, { error: overlapMessage(overlap, await isTeamPlayer(side)) })
    // Locks the request, checks it's still open and ours, and declines offers that no longer fit.
    const { data: declined, error: e } = await supabaseAdmin.rpc('scrim_edit_request', {
      p_request_id: scrim.id,
      p_side: scrim.storedSide,
      p_window_start: v.window_start.toISOString(),
      p_window_end: v.window_end.toISOString(),
      p_map_count: v.map_count,
      p_maps: v.maps,
      p_note: v.note || null,
      p_time_crunch: v.time_crunch || null,
    })
    if (e?.message?.includes('scrim_conflict')) {
      const closed = refusal('closed')
      return fail(closed.status, { error: closed.message })
    }
    if (e) throw error(500, 'Failed to save the scrim request.')
    inBackground('scrim announcement', () => refreshRequestAnnouncement(scrim.id, url.origin))
    kickScrimSync(url.origin)
    return { edited: true, declined: Number(declined ?? 0) }
  },

  withdraw: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const requestId = await formId(event.request, 'request_id')
    return act(event, { kind: 'withdraw', requestId }, { withdrawn: true })
  },
  cancel: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const requestId = await formId(event.request, 'request_id')
    return act(event, { kind: 'cancel', requestId }, { cancelled: true })
  },
  withdrawOffer: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const offerId = await formId(event.request, 'offer_id')
    return act(event, { kind: 'withdrawOffer', offerId }, { withdrawnOffer: true })
  },
  decline: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const offerId = await formId(event.request, 'offer_id')
    return act(event, { kind: 'decline', offerId }, { declined: true })
  },
  undoDecline: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const offerId = await formId(event.request, 'offer_id')
    return act(event, { kind: 'undoDecline', offerId }, { restored: true })
  },
  accept: async (event) => {
    if (!scrimsEnabled()) throw error(404)
    const offerId = await formId(event.request, 'offer_id')
    return act(event, { kind: 'accept', offerId }, { accepted: true })
  },
} satisfies Actions
