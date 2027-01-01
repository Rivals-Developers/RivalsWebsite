import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
import type { PickemEvent } from '#lib/pickems.ts'
import { START_POINTS } from '#lib/predictions.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { notifyMany } from '#lib/server/notifications/index.ts'
import { fetchAllRowsByKeyResult, fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'
import {
  inBackground,
  pingMatchTeams,
  postMatchCancelled,
  postMatchResult,
  postMatchScheduled,
} from '#lib/server/discord/announce.ts'
import { runInBackground } from '#lib/server/background.ts'
import { loadMissingPickers } from '#lib/server/predictions.ts'

/*
 * Fan-out notifications for league events that concern more than one person:
 * a match's two rosters, or everyone in a pick'em. Like the rest of the
 * notifications layer these never throw — they run after the primary action
 * has already succeeded.
 *
 * Each one also queues the matching Discord post (after the response, see
 * #lib/server/discord/announce). Pass `announce: false` from any rebuild,
 * backfill or re-import path that reuses these, so Discord stays quiet.
 */

export type EventOptions = {
  announce?: boolean
  /** False when the caller pings the teams itself, with more to say. */
  pingTeams?: boolean
}

type MatchSummary = {
  id: string
  season_id: string | null
  team_a_id: string | null
  team_b_id: string | null
  winner_team_id: string | null
  team_a_score: number | null
  team_b_score: number | null
  scheduled_at: string | null
  seasons: { is_active: boolean | null } | Array<{ is_active: boolean | null }> | null
}

async function loadMatch(matchId: string): Promise<MatchSummary | null> {
  const { data, error } = await supabaseAdmin
    .from('matches')
    .select(
      'id, season_id, team_a_id, team_b_id, winner_team_id, team_a_score, team_b_score, scheduled_at, seasons (is_active)'
    )
    .eq('id', matchId)
    .maybeSingle()
  if (error) console.error('Failed to load match for notifications:', error)
  return (data as MatchSummary | null) ?? null
}

/**
 * Only matches in the active season notify. Admins backfill and re-edit past
 * seasons constantly, and those players don't need a feed full of history.
 */
function isLiveSeason(match: MatchSummary): boolean {
  const season = Array.isArray(match.seasons) ? match.seasons[0] : match.seasons
  return Boolean(season?.is_active)
}

async function loadTeamNames(teamIds: string[]): Promise<Map<string, string>> {
  if (teamIds.length === 0) return new Map()
  const { data } = await supabaseAdmin.from('teams').select('id, name').in('id', teamIds)
  return new Map((data ?? []).map((t) => [t.id as string, (t.name as string) || 'TBD']))
}

/** Profile ids currently rostered on each team (signed-in players only). */
async function loadRosters(teamIds: string[]): Promise<Map<string, string[]>> {
  const rosters = new Map<string, string[]>()
  if (teamIds.length === 0) return rosters
  const { data, error } = await supabaseAdmin
    .from('team_memberships')
    .select('team_id, profile_id')
    .in('team_id', teamIds)
    .eq('is_active', true)
    .is('left_at', null)
    .not('profile_id', 'is', null)
  if (error) console.error('Failed to load rosters for notifications:', error)
  for (const row of data ?? []) {
    const list = rosters.get(row.team_id as string) ?? []
    list.push(row.profile_id as string)
    rosters.set(row.team_id as string, list)
  }
  return rosters
}

type MatchSide = { teamId: string; opponentName: string; profileIds: string[] }

/** Each side of a live match with its roster and the opponent it faces. */
async function loadMatchSides(
  matchId: string
): Promise<{ match: MatchSummary; sides: MatchSide[] } | null> {
  const match = await loadMatch(matchId)
  if (!match || !isLiveSeason(match)) return null
  const teamIds = [match.team_a_id, match.team_b_id].filter((id): id is string => Boolean(id))
  if (teamIds.length === 0) return null

  const [names, rosters] = await Promise.all([loadTeamNames(teamIds), loadRosters(teamIds)])
  const sides: MatchSide[] = teamIds.map((teamId) => {
    const opponentId = teamId === match.team_a_id ? match.team_b_id : match.team_a_id
    return {
      teamId,
      opponentName: (opponentId && names.get(opponentId)) || 'TBD',
      profileIds: rosters.get(teamId) ?? [],
    }
  })
  return { match, sides }
}

function formatUtc(iso: string): string {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return `${date.toLocaleString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })} UTC`
}

function formatCentral(date: Date): string {
  return date.toLocaleString('en-US', {
    timeZone: LEAGUE_TIME_ZONE,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Tell both rosters their match time was set or moved. */
export async function notifyMatchScheduled(
  matchId: string,
  actorProfileId: string | null,
  options: EventOptions = {}
) {
  const { announce = true, pingTeams = true } = options
  if (announce) {
    inBackground('match scheduled', () => postMatchScheduled(matchId))
    runInBackground('Pick’em match notification', () => notifyMissingPicks(matchId))
  }
  try {
    const loaded = await loadMatchSides(matchId)
    if (!loaded?.match.scheduled_at) return
    const scheduledAt = loaded.match.scheduled_at
    if (announce && pingTeams)
      inBackground('match time ping', () =>
        pingMatchTeams(matchId, { kind: 'scheduled', scheduledAt })
      )
    const when = formatUtc(loaded.match.scheduled_at)
    await Promise.all(
      loaded.sides.map((side) =>
        notifyMany({
          recipientProfileIds: side.profileIds,
          type: 'match_scheduled',
          title: `Your match vs ${side.opponentName} is scheduled`,
          body: when ? `${when} — open the match for your local time.` : null,
          link: `/matches/${matchId}`,
          actorProfileId,
          entityType: 'match',
          entityId: matchId,
          // A reschedule refreshes the unread entry rather than stacking.
          dedupeKey: `match_scheduled:${matchId}`,
        })
      )
    )
  } catch (err) {
    console.error('Failed to notify match schedule:', err)
  }
}

/**
 * Tell everyone who plays along but has nothing on this match that it has a time,
 * and so a lock. People who never took part are left alone.
 */
async function notifyMissingPicks(matchId: string) {
  const match = await loadMatch(matchId)
  if (!match?.season_id || !match.scheduled_at || !isLiveSeason(match)) return
  const missing = await loadMissingPickers(match.season_id, matchId)
  if (!missing || missing.profileIds.length === 0) return
  const teamIds = [match.team_a_id, match.team_b_id].filter((id): id is string => Boolean(id))
  const names = await loadTeamNames(teamIds)
  const [a, b] = teamIds.map((id) => names.get(id) ?? 'TBD')
  await notifyMany({
    recipientProfileIds: missing.profileIds,
    type: 'pickem_opened',
    title: `${missing.stage ? 'Pick' : 'Predict'} ${a} vs ${b}`,
    body: `Your ${missing.stage ? 'pick' : 'prediction'} locks when the match starts: ${formatCentral(new Date(match.scheduled_at))} Central.`,
    link: `/pickems/${missing.seasonCode}?view=${missing.stage ?? 'weekly'}`,
    entityType: 'match',
    entityId: matchId,
    dedupeKey: `pickem_match:${matchId}`,
  })
}

/** Tell both teams' Discord roles their match lost its time (postponed, or cleared by staff). */
export function notifyMatchUnscheduled(matchId: string) {
  inBackground('match unscheduled ping', () => pingMatchTeams(matchId, { kind: 'unscheduled' }))
}

/** Tell both rosters the final result once a match is completed. */
export async function notifyMatchResult(
  matchId: string,
  actorProfileId: string,
  options: EventOptions = {}
) {
  if (options.announce !== false) inBackground('match result', () => postMatchResult(matchId))
  try {
    const loaded = await loadMatchSides(matchId)
    if (!loaded) return
    const { match } = loaded
    await Promise.all(
      loaded.sides.map((side) => {
        const isTeamA = side.teamId === match.team_a_id
        const own = (isTeamA ? match.team_a_score : match.team_b_score) ?? 0
        const other = (isTeamA ? match.team_b_score : match.team_a_score) ?? 0
        const outcome = !match.winner_team_id
          ? 'drew'
          : match.winner_team_id === side.teamId
            ? 'won'
            : 'lost'
        return notifyMany({
          recipientProfileIds: side.profileIds,
          type: 'match_result',
          title: `You ${outcome} ${own}–${other} vs ${side.opponentName}`,
          body: 'The result is final. Stats and standings have been updated.',
          link: `/matches/${matchId}`,
          actorProfileId,
          entityType: 'match',
          entityId: matchId,
          // A corrected score replaces the unread entry instead of adding one.
          dedupeKey: `match_result:${matchId}`,
        })
      })
    )
  } catch (err) {
    console.error('Failed to notify match result:', err)
  }
}

/** Tell both rosters a match was called off. */
export async function notifyMatchCancelled(
  matchId: string,
  actorProfileId: string | null,
  options: EventOptions = {}
) {
  if (options.announce !== false)
    inBackground('match cancelled', async () => {
      await postMatchCancelled(matchId)
      if (options.pingTeams !== false) await pingMatchTeams(matchId, { kind: 'cancelled' })
    })
  try {
    const loaded = await loadMatchSides(matchId)
    if (!loaded) return
    await Promise.all(
      loaded.sides.map((side) =>
        notifyMany({
          recipientProfileIds: side.profileIds,
          type: 'match_cancelled',
          title: `Your match vs ${side.opponentName} was cancelled`,
          body: 'Reach out to an admin if you think this is a mistake.',
          link: `/matches/${matchId}`,
          actorProfileId,
          entityType: 'match',
          entityId: matchId,
        })
      )
    )
  } catch (err) {
    console.error('Failed to notify match cancellation:', err)
  }
}

type ScrimSide = { name: string; profileIds: string[] }

/** Tell the people just added to a scrim's Discord thread about the offer, or the booking. */
export async function notifyScrimThread(scrim: {
  offerId: string
  booked: boolean
  proposedAt: Date
  offerer: ScrimSide
  requester: ScrimSide
}) {
  const { offerId, booked, offerer, requester } = scrim
  const when = formatCentral(scrim.proposedAt)
  const tell = (side: ScrimSide, opponent: ScrimSide) =>
    notifyMany({
      recipientProfileIds: side.profileIds,
      type: 'scrim_offered',
      title: booked
        ? `Your scrim vs ${opponent.name} is booked`
        : `${offerer.name} offered to scrim ${requester.name}`,
      body: `${when} Central. Talk it over in the private thread in #scrims.`,
      link: '/scrims',
      entityType: 'scrim_offer',
      entityId: offerId,
    })
  await Promise.all([tell(offerer, requester), tell(requester, offerer)])
}

type PickemSeason = { id: string; code: string; name: string }

/** Announce a newly opened pick'em to every member who can take part. */
export async function notifyPickemOpened(
  season: PickemSeason,
  { lockAt, rolling }: Pick<PickemEvent, 'lockAt' | 'rolling'>
) {
  try {
    const { data, error } = await fetchAllRowsByKeyResult<{ id: string }>(() =>
      supabaseAdmin.from('profiles').select('id').or('role.is.null,role.not.in.(restricted,banned)')
    )
    if (error) {
      console.error('Failed to load profiles for pick’em announcement:', error)
      return
    }
    const lock = lockAt ? formatUtc(lockAt) : ''
    await notifyMany({
      recipientProfileIds: data.map((p) => p.id),
      type: 'pickem_opened',
      title: rolling ? `${season.name} predictions are open` : `${season.name} Pick’em is open`,
      body: rolling
        ? `You start with ${START_POINTS.toLocaleString('en-US')} points. Put them on who you think wins each match.`
        : lock
          ? `Get your picks in before ${lock}.`
          : 'Get your picks in before it locks.',
      link: `/pickems/${season.code}`,
      entityType: 'season',
      entityId: season.id,
    })
  } catch (err) {
    console.error('Failed to announce pick’em:', err)
  }
}

/** Tell everyone who submitted picks that their score is in. */
export async function notifyPickemScored(season: PickemSeason, eventId: string) {
  try {
    const entered = (table: 'pickem_submissions' | 'match_predictions') =>
      fetchAllRowsResult(() =>
        supabaseAdmin.from(table).select('profile_id').eq('event_id', eventId).order('id')
      )
    const [picks, predictions] = await Promise.all([
      entered('pickem_submissions'),
      entered('match_predictions'),
    ])
    const error = picks.error ?? predictions.error
    if (error) {
      console.error('Failed to load who took part:', error)
      return
    }
    const people = [...picks.data, ...predictions.data].map((s) => s.profile_id as string)
    await notifyMany({
      recipientProfileIds: [...new Set(people)],
      type: 'pickem_scored',
      title: `${season.name} Pick’em results are in`,
      body: 'See how your picks scored on the leaderboard.',
      link: `/pickems/${season.code}`,
      entityType: 'season',
      entityId: season.id,
    })
  } catch (err) {
    console.error('Failed to notify pick’em scores:', err)
  }
}
