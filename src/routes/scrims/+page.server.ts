// Scrim finder board and actions. See docs/scrim-finder-design.md.
import { scrimsEnabled } from '#lib/scrims/enabled.ts'
import { dev } from '$app/env'
import { error, fail, type Actions } from '@sveltejs/kit'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { MAX_OPEN_REQUESTS, parseEdit, parseOffer, parsePost } from '#lib/scrims/input.ts'
import * as lifecycle from '#lib/scrims/lifecycle.ts'
import {
  loadPersonalTeams,
  loadScrim,
  OFFER_COLUMNS,
  refusal,
  REQUEST_COLUMNS,
  toScrimRequest,
} from '#lib/server/scrims/store.ts'
import {
  leagueTeamOf,
  sideForProfile,
  sideOf,
  type Side,
  type SideRow,
} from '#lib/server/scrims/sides.ts'
import { actorFor, makeMove, type Move } from '#lib/server/scrims/moves.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { previewConfig, sendTestPreview } from '#lib/server/scrims/test-preview.ts'
import { kickScrimSync, refreshRequestAnnouncement } from '#lib/server/scrims/discord.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { loadStandings } from '#lib/server/leaderboard/standings.ts'
import { getValorantMapList } from '#lib/server/valorant/maps.ts'
import { findOwnOverlap, overlapMessage } from '#lib/server/scrims/overlap.ts'
import { loadScrimMapOptions } from '#lib/server/scrims/maps.ts'
import {
  personalTeam,
  SCRIM_THREAD_WINDOW_MS,
  type ScrimRequest,
  type Team,
} from '#lib/scrims/rules.ts'
import type { BoardData } from './board.svelte'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!scrimsEnabled()) throw error(404)
  const { user } = locals
  const now = new Date()
  // None of these needs another's answer. The board's rows stay on the server until `loadBoard`
  // has picked out what this viewer may see.
  const [teams, maps, viewer, mapOptions, boardRows, publicRows] = await Promise.all([
    loadLeagueTeams(),
    getValorantMapList().catch(() => []),
    user ? loadViewer(user) : null,
    user ? loadScrimMapOptions() : [],
    user ? selectBoardRows(now) : null,
    user ? null : selectPublicRows(now),
  ])
  // Map name (lowercase) -> wide list-view art, for map strips on the cards.
  const art = Object.fromEntries(maps.map((m) => [m.displayName.toLowerCase(), m.listViewIcon]))

  if (!viewer || !boardRows)
    return {
      art,
      board: null,
      mapOptions: [],
      signedIn: !!user,
      publicRequests: await loadPublicRequests(publicRows ?? (await selectPublicRows(now)), teams),
    }
  const board = await loadBoard(viewer, boardRows, teams, now)
  return { art, board, mapOptions, signedIn: true, publicRequests: [] }
}

/** The season's teams by id, with their records. Shared for a minute: the board reloads often. */
async function loadLeagueTeams(): Promise<Map<string, Team>> {
  const { rows } = await (
    publicDataCache.wrap('scrims:standings', () =>
      loadStandings(undefined, { tableOnly: true })
    ) as ReturnType<typeof loadStandings>
  ).catch(() => ({ rows: [] }))
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: r.name,
        tag: r.tag,
        logo_url: r.logo_url,
        league: r.id,
        standing:
          r.stats?.rank != null
            ? { rank: r.stats.rank, wins: r.stats.series_wins, losses: r.stats.series_losses }
            : null,
      },
    ])
  )
}

type Viewer = { profile: Awaited<ReturnType<typeof requireProfile>>; side: Side }

/** The signed-in viewer and the side they act as, or null for a restricted account. */
async function loadViewer(user: NonNullable<App.Locals['user']>): Promise<Viewer | null> {
  const profile = await requireProfile(user)
  const side = await sideForProfile(profile)
  return side && { profile, side }
}

const teamOrUnknown = (teams: Map<string, Team>, id: string): Team =>
  teams.get(id) ?? { id, name: 'Unknown team', tag: null, logo_url: null, league: id }

/** League teams from the standings, pickup sides from their players' profiles. */
async function namer(teams: Map<string, Team>, rows: SideRow[]) {
  const personal = await loadPersonalTeams(rows)
  return (id: string) => personal.get(id) ?? teamOrUnknown(teams, id)
}

/** Open requests and current bookings with their offers, whoever they belong to. */
const selectBoardRows = (now: Date) =>
  // One query, so a booking saved meanwhile can't show as an open request with an accepted offer.
  supabaseAdmin
    .from('scrim_requests')
    .select(
      `${REQUEST_COLUMNS}, offers:scrim_offers!scrim_offers_request_id_fkey (${OFFER_COLUMNS})`
    )
    .or(
      `and(status.eq.open,window_end.gt.${now.toISOString()}),and(status.eq.booked,scheduled_at.gt.${new Date(+now - SCRIM_THREAD_WINDOW_MS).toISOString()})`
    )
    .in('offers.status', ['pending', 'accepted', 'declined', 'cancelled'])
    .order('created_at', { referencedTable: 'offers' })

/** Open requests, plus my bookings, with only the offers my side may see. */
async function loadBoard(
  { profile, side }: Viewer,
  { data: requestRows, error: e }: Awaited<ReturnType<typeof selectBoardRows>>,
  teams: Map<string, Team>,
  now: Date
): Promise<BoardData> {
  if (e) throw error(500, 'Failed to load scrim requests.')

  const [name, me] = await Promise.all([
    namer(
      teams,
      requestRows.flatMap((r) => [r, ...r.offers])
    ),
    side.column === 'team_id'
      ? teamOrUnknown(teams, side.id)
      : leagueTeamOf(side).then((league) => personalTeam(profile, league)),
  ])
  // A captain's rows from before they captained (their own pickup side) are still theirs.
  const isMine = (id: string) => id === side.id || id === side.profileId
  const team = (id: string) => (isMine(id) ? me : name(id))
  const sent: BoardData['sent'] = []
  const requests: ScrimRequest[] = []
  for (const { offers, ...row } of requestRows) {
    const mineRequest = isMine(sideOf(row))
    // Only my own request shows every offer; on others' requests I see only mine.
    const visible = offers.filter((o) => mineRequest || isMine(sideOf(o)))
    const request = toScrimRequest(row, visible, team, now)
    if (!request) continue
    requests.push(request)
    for (const offer of request.offers)
      if (offer.team.id === side.id) sent.push({ requestId: row.id, offer })
  }
  return { me, requests, sent }
}

const selectPublicRows = (now: Date) =>
  supabaseAdmin
    .from('scrim_requests')
    .select(REQUEST_COLUMNS)
    .eq('status', 'open')
    .gt('window_end', now.toISOString())
    .order('window_start')

/** Open requests for signed-out and restricted viewers. Offers, bookings, and threads stay private. */
async function loadPublicRequests(
  { data: rows, error: e }: Awaited<ReturnType<typeof selectPublicRows>>,
  teams: Map<string, Team>
): Promise<ScrimRequest[]> {
  if (e) throw error(500, 'Failed to load scrim requests.')
  const name = await namer(teams, rows ?? [])
  return (rows ?? [])
    .map((row) => toScrimRequest(row, [], name))
    .filter((r): r is ScrimRequest => r !== null)
}

/** The side the signed-in user acts as; 401 signed out, 403 restricted. */
async function requireSide(user: App.Locals['user']): Promise<Side> {
  const side = await sideForProfile(await requireProfile(user))
  if (!side) throw error(403, 'Your account is restricted and cannot participate.')
  return side
}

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
    if (overlap) return fail(409, { error: overlapMessage(overlap) })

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
    const target = await loadScrim(parsed.value.request_id)
    const reason = lifecycle.checkOffer(
      target,
      // Refuses an offer on the captain's own earlier pickup-side request as 'own-request'.
      target.team.id === side.profileId ? side.profileId : side.id,
      parsed.value.proposed_at,
      new Date(),
      parsed.value.block_count,
      // A pickup player can't offer on their own league team's request, nor a captain on a player's.
      await leagueTeamOf(side)
    )
    if (reason) {
      const { status, message } = refusal(reason)
      return fail(status, { error: message })
    }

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

    const scrim = await loadScrim(v.request_id)
    const actor = actorFor(side, scrim)
    if (scrim.team.id !== actor) {
      const { status, message } = refusal('forbidden')
      return fail(status, { error: message })
    }
    // The request's own side: a captain's earlier pickup request is the profile's.
    const owner = actor === side.id ? side : { ...side, column: 'profile_id' as const, id: actor }
    const overlap = await findOwnOverlap(owner, v.window_start, v.window_end, new Date(), scrim.id)
    if (overlap) return fail(409, { error: overlapMessage(overlap) })
    // Locks the request, checks it's still open and ours, and declines offers that no longer fit.
    const { data: declined, error: e } = await supabaseAdmin.rpc('scrim_edit_request', {
      p_request_id: scrim.id,
      p_side: actor,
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
