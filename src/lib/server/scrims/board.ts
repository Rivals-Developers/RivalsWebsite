import { error } from '@sveltejs/kit'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  loadPersonalTeams,
  OFFER_COLUMNS,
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
import { publicDataCache } from '#lib/server/cache.ts'
import { loadStandings } from '#lib/server/leaderboard/standings.ts'
import { loadScrimMapOptions } from '#lib/server/scrims/maps.ts'
import {
  personalTeam,
  SCRIM_THREAD_WINDOW_MS,
  type ScrimRequest,
  type Team,
  type Offer,
} from '#lib/scrims/rules.ts'

/** Only return requests and offers this viewer may see, including their earlier pickup side. */
export async function loadScrimBoard(user: App.Locals['user'], now: Date) {
  // None of these needs another's answer. The board's rows stay on the server until `loadBoard`
  // has picked out what this viewer may see.
  const [teams, viewer, mapOptions, boardRows, publicRows] = await Promise.all([
    loadLeagueTeams(),
    user ? loadViewer(user) : null,
    user ? loadScrimMapOptions() : [],
    user ? selectBoardRows(now) : null,
    user ? null : selectPublicRows(now),
  ])
  if (!viewer || !boardRows)
    return {
      board: null,
      mapOptions: [],
      publicRequests: await loadPublicRequests(publicRows ?? (await selectPublicRows(now)), teams),
    }
  const board = await loadBoard(viewer, boardRows, teams, now)
  return { board, mapOptions, publicRequests: [] }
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
) {
  if (e) throw error(500, 'Failed to load scrim requests.')

  // A captain's rows from before they captained (their own pickup side) are still theirs.
  const isMine = (id: string) => id === side.id || id === side.profileId
  const visibleRows = requestRows.flatMap(({ offers, ...row }) => {
    // The request owner sees all offers. Other sides see only their own.
    const visible = isMine(sideOf(row)) ? offers : offers.filter((o) => isMine(sideOf(o)))
    // A competing offer does not grant access to the booked scrim or its thread.
    if (row.status === 'booked' && !visible.some((o) => o.id === row.accepted_offer_id)) return []
    return [{ ...row, offers: visible }]
  })

  const [name, me] = await Promise.all([
    namer(
      teams,
      visibleRows.flatMap((r) => [r, ...r.offers])
    ),
    side.column === 'team_id'
      ? teamOrUnknown(teams, side.id)
      : leagueTeamOf(side).then((league) => personalTeam(profile, league)),
  ])
  const team = (id: string) => (isMine(id) ? me : name(id))
  const sent: { requestId: string; offer: Offer }[] = []
  const requests: ScrimRequest[] = []
  for (const row of visibleRows) {
    const request = toScrimRequest(row, row.offers, team, now)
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
