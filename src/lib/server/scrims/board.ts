import { error } from '@sveltejs/kit'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  OFFER_COLUMNS,
  REQUEST_COLUMNS,
  toScrimRequest,
  type Sides,
} from '#lib/server/scrims/store.ts'
import {
  leagueTeamOf,
  leagueTeamsOf,
  manages,
  ownerOf,
  profileIdsOf,
  sideForProfile,
  sideOf,
  type Side,
  type SideRow,
} from '#lib/server/scrims/sides.ts'
import { loadTeamsById } from '#lib/server/teams/lookup.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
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

/** Only return requests and offers this viewer may see: their own and their team's. */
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

/**
 * Names every side among `rows`: league teams from the standings, or by id when the running
 * season doesn't have them (the next season's teams), and pickup sides from their players.
 */
async function loadSides(teams: Map<string, Team>, rows: SideRow[], also: string | null = null) {
  const profileIds = profileIdsOf(rows)
  const [profiles, leagues, queued] = await Promise.all([
    profileIds.length
      ? supabaseAdmin.from('profiles').select('id, display_name').in('id', profileIds)
      : { data: [], error: null },
    leagueTeamsOf(profileIds),
    loadQueuedTeams(),
  ])
  if (profiles.error) throw error(500, 'Failed to load scrim players.')
  const teamIds = [...rows.map((row) => row.team_id), ...leagues.values(), also]
  const others = await loadTeamsById(teamIds.filter((id) => id && !teams.has(id)))
  const league = (id: string): Team => {
    const known = teams.get(id) ?? others.get(id)
    return known
      ? { ...known, league: id, has_page: !queued.has(id) }
      : { id, name: 'Unknown team', tag: null, logo_url: null, league: id }
  }
  const pickup = new Map(
    (profiles.data ?? []).map((p) => [p.id, personalTeam(p, leagues.get(p.id) ?? null)])
  )
  const stored = (row: SideRow) => pickup.get(sideOf(row)) ?? league(sideOf(row))
  const sides: Sides = {
    stored,
    team: (row) => {
      const owner = ownerOf(row, leagues)
      return owner === row.profile_id ? stored(row) : league(owner)
    },
  }
  return { sides, leagues, league }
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

/** Open requests, plus my team's bookings, with only the offers my side may see. */
async function loadBoard(
  { profile, side }: Viewer,
  { data: requestRows, error: e }: Awaited<ReturnType<typeof selectBoardRows>>,
  teams: Map<string, Team>,
  now: Date
) {
  if (e) throw error(500, 'Failed to load scrim requests.')

  // Rosters first: a request a teammate posted is mine to see as well.
  const myTeam = await leagueTeamOf(side)
  const { sides, leagues, league } = await loadSides(
    teams,
    requestRows.flatMap((r) => [r, ...r.offers]),
    myTeam
  )
  const me = myTeam ? league(myTeam) : personalTeam(profile)
  const isMine = (row: SideRow) => ownerOf(row, leagues) === me.id
  const visibleRows = requestRows.flatMap(({ offers, ...row }) => {
    // The request owner sees all offers. Other sides see only their own.
    const visible = isMine(row) ? offers : offers.filter(isMine)
    // A competing offer does not grant access to the booked scrim or its thread.
    if (row.status === 'booked' && !visible.some((o) => o.id === row.accepted_offer_id)) return []
    return [{ ...row, offers: visible }]
  })

  const viewed: Sides = { ...sides, manages: (row) => manages(side, row, leagues) }
  const sent: { requestId: string; offer: Offer }[] = []
  const requests: ScrimRequest[] = []
  for (const row of visibleRows) {
    const request = toScrimRequest(row, row.offers, viewed, now)
    if (!request) continue
    requests.push(request)
    for (const offer of request.offers)
      if (offer.team.id === me.id) sent.push({ requestId: row.id, offer })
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
  const { sides } = await loadSides(teams, rows ?? [])
  return (rows ?? [])
    .map((row) => toScrimRequest(row, [], sides))
    .filter((r): r is ScrimRequest => r !== null)
}
