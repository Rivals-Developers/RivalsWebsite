import { hasStageBrackets, parseStageDesignation } from '#lib/seasons/stage-brackets.ts'
import { runInBackground } from '#lib/server/background.ts'
import { filterMatchDmOptIns } from './match-dms'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getTeamLogoUrl } from '#lib/server/teams/logo.ts'
import { resolveMatchStageKey, sectionLabel, type SectionKey } from '#lib/stats/sections.ts'
import type { PickemEvent } from '#lib/pickems.ts'
import { loadPickemFinal } from '#lib/server/pickem-final.ts'
import { loadStandings, saveAnnouncedOrder } from '#lib/server/leaderboard/standings.ts'
import { loadSeasonReplay } from '#lib/server/leaderboard/history.ts'
import { postSeasonWeek } from '#lib/server/leaderboard/post-season-week.ts'
import { loadLeagueWeekPerformers } from '#lib/server/leaderboard/weekly-performers.ts'
import { ranksAsOf, seriesPlayedBetween } from '#lib/server/leaderboard/rank-history.ts'
import { cardVersion } from '#lib/meta.ts'
import {
  isDryRun,
  siteUrl,
  streamPingRoleId,
  announcementsPingRoleId,
  webhookOptions,
  webhookUrlFor,
  type DiscordChannel,
} from './config'
import { seasonTakesTeamPosts, type SeasonOpenFields } from './season-open'
import {
  adminAlertPayload,
  articlePublishedPayload,
  matchCancelledPayload,
  matchReminderPayload,
  matchResultPayload,
  matchScheduledPayload,
  pickemLockWarningPayload,
  pickemLockedPayload,
  pickemOpenedPayload,
  bracketPickemTitle,
  pickemFinalPayload,
  streamAddedPayload,
  streamEndedPayload,
  streamLivePayload,
  teamLogoPayload,
  vodPayload,
  weeklyPostSeasonPayload,
  weeklyStandingsPayload,
  withRolePing,
  withUserPings,
  vodStageLine,
  type AdminAlert,
  type MatchRef,
  type PickemRef,
  type StreamInput,
  type TeamRef,
  type WeeklyPerformerLine,
  type WeeklyStandingsRow,
} from './embeds'
import {
  deletePost,
  matchThreadId,
  sendOnce,
  upsertPost,
  type PostKey,
  type UpsertMode,
} from './posts'
import { matchPingMessage, teamRoleIds, type MatchPing, type PingTeam } from './team-pings'
import { discordConfig, sendDirectMessage } from '#lib/server/discord-events/api.ts'
import { executeWebhook, type WebhookPayload } from './webhook'
import { changelogPayloads, diffSiteContent } from './changelog'
import type { SiteContentDocuments, SiteContentKey } from '#lib/content/documents.ts'

/*
 * Automatic Discord posts for site events.
 *
 * Callers fire these and move on: the work runs after the response through
 * Vercel's waitUntil, and every failure is logged, never thrown. Only events
 * in the active season post, so backfills and edits to past seasons stay out
 * of Discord. Bulk and rebuild paths never call these; callers that share
 * code with them pass `announce: false` through the notification layer.
 */

/** Run `task` after the response without letting it fail the request. */
export function inBackground(label: string, task: () => Promise<unknown>): void {
  runInBackground(`Discord ${label}`, task)
}

async function post(
  channel: DiscordChannel,
  kind: string,
  subjectId: string,
  payload: WebhookPayload,
  opts: { mode?: UpsertMode; threadId?: string | null; ping?: boolean } = {}
) {
  const url = webhookUrlFor(channel)
  if (!url) return 'skipped' as const
  const key: PostKey = { kind, subjectId, channel }
  const { ping = true, ...upsertOpts } = opts
  // Posts in #rivals-annoucements ping @Rivals Player unless they opt out.
  const body =
    channel === 'announcements' && ping ? withRolePing(payload, announcementsPingRoleId()) : payload
  return upsertPost(key, url, body, { ...webhookOptions(), ...upsertOpts })
}

async function remove(channel: DiscordChannel, kind: string, subjectId: string) {
  const url = webhookUrlFor(channel)
  if (!url) return false
  return deletePost({ kind, subjectId, channel }, url, webhookOptions())
}

// ── Loading ─────────────────────────────────────────────────────────────────

type TeamRel = {
  id: string
  name: string | null
  tag: string | null
  discord_role_id?: string | null
}
type SeasonRel = { id: string; name: string | null; code: string | null; is_active: boolean | null }

const one = <T>(rel: T | T[] | null | undefined): T | null =>
  Array.isArray(rel) ? (rel[0] ?? null) : (rel ?? null)

export type LoadedMatch = MatchRef & {
  status: string
  seasonId: string | null
  scoreA: number
  scoreB: number
  winnerTeamId: string | null
  teamAId: string | null
  teamBId: string | null
  /** Both sides as the match thread pings them; null for a side still to be decided. */
  pingTeams: [PingTeam | null, PingTeam | null]
  stage: string | null
  /** The section it is filed under, or guessed from its designation. */
  stageKey: SectionKey | null
  designation: string | null
  vodUrl: string | null
  /** metadata.forfeit when the whole match was decided by forfeit. */
  forfeit: { kind: 'no_show' | 'admin_award'; teamId: string | null; reason: string | null } | null
}

type RawForfeit = {
  kind?: unknown
  forfeiting_team_id?: unknown
  reason?: unknown
  label?: unknown
}

function matchForfeit(raw: RawForfeit | null | undefined): LoadedMatch['forfeit'] {
  if (!raw || (raw.kind !== 'no_show' && raw.kind !== 'admin_award')) return null
  return {
    kind: raw.kind,
    teamId: typeof raw.forfeiting_team_id === 'string' ? raw.forfeiting_team_id : null,
    reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null,
  }
}

const pingTeam = (team: TeamRel | null): PingTeam | null =>
  team && { ...team, name: team.name || 'TBD' }

/** A match in the active season that visitors can see, or null. */
export async function loadAnnounceableMatch(matchId: string): Promise<LoadedMatch | null> {
  const { data: match, error } = await supabaseAdmin
    .from('matches')
    .select(
      `id, status, approval_status, scheduled_at, best_of, stage,
       team_a_id, team_b_id, team_a_score, team_b_score, winner_team_id, metadata, season_id,
       season:seasons (id, name, code, is_active),
       team_a:teams!matches_team_a_id_fkey (id, name, tag, discord_role_id),
       team_b:teams!matches_team_b_id_fkey (id, name, tag, discord_role_id)`
    )
    .eq('id', matchId)
    .maybeSingle()
  if (error) console.error('Failed to load match for Discord:', error)
  if (!match || match.approval_status !== 'approved') return null
  const season = one(match.season as SeasonRel | SeasonRel[] | null)
  if (!season?.is_active) return null

  const a = one(match.team_a as TeamRel | TeamRel[] | null)
  const b = one(match.team_b as TeamRel | TeamRel[] | null)
  const metadata = match.metadata as {
    designation?: string
    youtube_vod_url?: string
    forfeit?: RawForfeit
  } | null
  const designation = metadata?.designation?.trim() || null
  const stageText = match.stage ? sectionLabel(match.stage) : null

  return {
    matchId: match.id as string,
    siteUrl: siteUrl(),
    teamA: { name: a?.name || 'TBD', tag: a?.tag ?? null },
    teamB: { name: b?.name || 'TBD', tag: b?.tag ?? null },
    event:
      [season.name?.replace(/\s+/g, ' '), vodStageLine(stageText, designation)]
        .filter(Boolean)
        .join(' · ') || null,
    scheduledAt: (match.scheduled_at as string | null) ?? null,
    bestOf: (match.best_of as number | null) ?? null,
    status: match.status as string,
    seasonId: (match.season_id as string | null) ?? season.id,
    scoreA: (match.team_a_score as number | null) ?? 0,
    scoreB: (match.team_b_score as number | null) ?? 0,
    winnerTeamId: (match.winner_team_id as string | null) ?? null,
    teamAId: (match.team_a_id as string | null) ?? null,
    teamBId: (match.team_b_id as string | null) ?? null,
    pingTeams: [pingTeam(a), pingTeam(b)],
    stage: stageText,
    stageKey: resolveMatchStageKey(match.stage, designation),
    designation,
    vodUrl: metadata?.youtube_vod_url?.trim() || null,
    forfeit: matchForfeit(metadata?.forfeit),
  }
}

/** Map rows as stored: forfeits keep the conceding team id, resolved to a side later. */
async function loadMaps(matchId: string) {
  const { data } = await supabaseAdmin
    .from('match_maps')
    .select('map_order, map_name, team_a_rounds, team_b_rounds, is_voided, metadata')
    .eq('match_id', matchId)
    .order('map_order')
  return (data ?? []).flatMap((m) => {
    if (m.is_voided || m.team_a_rounds == null || m.team_b_rounds == null) return []
    const raw = (m.metadata as { forfeit?: RawForfeit } | null)?.forfeit
    const forfeit = raw
      ? {
          teamId: typeof raw.forfeiting_team_id === 'string' ? raw.forfeiting_team_id : null,
          label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : null,
        }
      : null
    // A forfeited map was never played, so it has no map name; keep it anyway.
    if (!m.map_name && !forfeit) return []
    return [
      {
        name: (m.map_name as string | null) || null,
        a: m.team_a_rounds as number,
        b: m.team_b_rounds as number,
        forfeit,
      },
    ]
  })
}

/**
 * The series' top ACS, when player stats have been imported. Read from the
 * per-map rows, like the match page: player_match_stats only holds players
 * linked to a profile and has no player name.
 */
async function loadMvp(matchId: string) {
  const [{ data: rows, error }, { data: maps }] = await Promise.all([
    supabaseAdmin
      .from('player_match_map_stats')
      .select('match_map_id, profile_id, team_id, player_name, agents, acs')
      .eq('match_id', matchId)
      .not('acs', 'is', null),
    supabaseAdmin.from('match_maps').select('id, is_voided').eq('match_id', matchId),
  ])
  if (error) {
    console.error('Failed to load map stats for the match MVP:', error)
    return null
  }
  const voided = new Set((maps ?? []).filter((m) => m.is_voided).map((m) => m.id as string))

  const byPlayer = new Map<string, { name: string; acs: number[]; agents: string[] }>()
  for (const row of rows ?? []) {
    if (voided.has(row.match_map_id as string)) continue
    const name = String(row.player_name ?? '').trim()
    const key = row.profile_id
      ? `p:${row.profile_id}`
      : `n:${row.team_id ?? ''}:${name.toLowerCase()}`
    if (!name && !row.profile_id) continue
    const entry = byPlayer.get(key) ?? { name, acs: [], agents: [] }
    if (!entry.name) entry.name = name
    entry.acs.push(Number(row.acs))
    entry.agents.push(
      ...String(row.agents ?? '')
        .split(/[\s,/]+/)
        .filter(Boolean)
    )
    byPlayer.set(key, entry)
  }

  let top: { name: string; acs: number; agents: string[] } | null = null
  for (const entry of byPlayer.values()) {
    if (!entry.name) continue
    const acs = entry.acs.reduce((a, b) => a + b, 0) / entry.acs.length
    if (!top || acs > top.acs) top = { name: entry.name, acs, agents: entry.agents }
  }
  if (!top) return null

  // The agent they played most across the series.
  const counts = new Map<string, number>()
  for (const agent of top.agents) counts.set(agent, (counts.get(agent) ?? 0) + 1)
  const agent = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return { name: top.name.split('#')[0], acs: top.acs, agent }
}

// ── Matches ─────────────────────────────────────────────────────────────────

/** Where to predict this season's matches, while a rolling pick'em is open. */
async function rollingPickemUrl(seasonId: string | null, view: string): Promise<string | null> {
  if (!seasonId) return null
  const { data } = await supabaseAdmin
    .from('pickem_events')
    .select('config, season:seasons (code)')
    .eq('season_id', seasonId)
    .eq('format', 'matchups')
    .eq('status', 'open')
    .maybeSingle()
  const season = one(data?.season as { code: string } | Array<{ code: string }> | null)
  if (!season || !(data?.config as { rolling?: unknown } | null)?.rolling) return null
  return `${siteUrl()}/pickems/${season.code}?view=${view}`
}

/** Where to pick this match, or null when the rolling pick'em doesn't take it. */
async function matchPickemUrl(match: LoadedMatch): Promise<string | null> {
  const stage = parseStageDesignation(match.designation)?.stage
  // Playoff bracket series belong to the bracket pick'em, which locks as a whole.
  if (!stage && match.stageKey !== null && match.stageKey !== 'regular') return null
  return rollingPickemUrl(match.seasonId, stage ?? 'weekly')
}

/**
 * The match's r5-match-scheduling thread gets one schedule post: the first
 * time is posted, a new time edits it and marks it rescheduled, and a
 * cancellation edits it to say so. No linked thread, no post.
 */
export async function postMatchScheduled(matchId: string) {
  const match = await loadAnnounceableMatch(matchId)
  if (!match?.scheduledAt) return
  const threadId = await matchThreadId(matchId)
  if (!threadId) return
  const pickemUrl = await matchPickemUrl(match)
  const first = await post(
    'scheduling',
    'match_schedule',
    matchId,
    matchScheduledPayload({ ...match, pickemUrl }),
    {
      mode: 'once',
      threadId,
    }
  )
  if (first === 'skipped') {
    await post(
      'scheduling',
      'match_schedule',
      matchId,
      matchScheduledPayload({ ...match, pickemUrl, rescheduled: true }),
      {
        mode: 'edit',
        threadId,
      }
    )
  }
}

/**
 * Ping both teams' roles in the match's thread. Always a new message, because
 * Discord doesn't notify on the edits that keep the schedule post and the
 * bot's replies up to date. Nothing is sent until a team has a role, or for a
 * start time that has passed (a backfill).
 */
export async function pingMatchTeams(matchId: string, ping: MatchPing) {
  if (ping.kind === 'scheduled' && Date.parse(ping.scheduledAt) <= Date.now()) return
  const url = webhookUrlFor('scheduling')
  if (!url) return
  const match = await loadAnnounceableMatch(matchId)
  const message = match && matchPingMessage(match.pingTeams, ping)
  if (!message) return
  const threadId = await matchThreadId(matchId)
  if (!threadId) return
  await executeWebhook(url, message, { ...webhookOptions(), threadId })
}

export async function postMatchCancelled(matchId: string) {
  const match = await loadAnnounceableMatch(matchId)
  if (!match) return
  const threadId = await matchThreadId(matchId)
  if (!threadId) return
  await post('scheduling', 'match_schedule', matchId, matchCancelledPayload(match), { threadId })
}

/**
 * Discord user ids of everyone on the two rosters who has a linked Discord
 * account. Teams are per season, so active memberships of these team ids are
 * this season's rosters.
 */
async function loadRosterDiscordIds(teamIds: Array<string | null>): Promise<string[]> {
  const ids = teamIds.filter((id): id is string => Boolean(id))
  if (ids.length === 0) return []
  const { data: members, error: memberError } = await supabaseAdmin
    .from('team_memberships')
    .select('profile_id')
    .in('team_id', ids)
    .eq('is_active', true)
    .is('left_at', null)
    .not('profile_id', 'is', null)
  if (memberError) console.error('Failed to load rosters for the match reminder:', memberError)
  const profileIds = [...new Set((members ?? []).map((m) => m.profile_id as string))]
  if (profileIds.length === 0) return []
  const { data: profiles, error: profileError } = await supabaseAdmin
    .from('profiles')
    .select('discord_id')
    .in('id', profileIds)
    .not('discord_id', 'is', null)
  if (profileError)
    console.error('Failed to load Discord ids for the match reminder:', profileError)
  return [...new Set((profiles ?? []).map((p) => p.discord_id as string))]
}

/**
 * The morning-of reminder: posted in the match's thread once per start time,
 * pinging each team's role (or its rostered players, for a team with no role
 * yet), and DMed to the rostered players who opted in with `/match-dms on`.
 */
export async function postMatchReminder(matchId: string) {
  const match = await loadAnnounceableMatch(matchId)
  if (!match?.scheduledAt || match.status !== 'scheduled') return
  const roles = teamRoleIds(match.pingTeams)
  const roleless = match.pingTeams.flatMap((t) => (t && !teamRoleIds([t]).length ? [t.id] : []))
  const [threadId, players, mentioned] = await Promise.all([
    matchThreadId(matchId),
    loadRosterDiscordIds([match.teamAId, match.teamBId]),
    loadRosterDiscordIds(roleless),
  ])
  // Keyed on the start time, so a rescheduled match gets a fresh reminder.
  const reminderKey = `${matchId}:${match.scheduledAt}`
  const reminder = matchReminderPayload(match)

  if (threadId) {
    const pinged = withUserPings(roles.reduce(withRolePing, reminder), mentioned)
    await post('scheduling', 'match_reminder', reminderKey, pinged, { mode: 'once', threadId })
  }
  const dmRecipients = await filterMatchDmOptIns(players)
  await dmMatchReminder(reminderKey, reminder, dmRecipients, threadId)
}

async function dmMatchReminder(
  reminderKey: string,
  reminder: WebhookPayload,
  players: string[],
  threadId: string | null
) {
  const config = discordConfig()
  if (!config || players.length === 0) return
  const body: WebhookPayload = {
    ...reminder,
    content: threadId
      ? `Your match is today. Scheduling thread: https://discord.com/channels/${config.guildId}/${threadId}`
      : 'Your match is today.',
    allowed_mentions: { parse: [] },
  }
  for (const userId of players) {
    await sendOnce(
      { kind: 'match_reminder_dm', subjectId: `${reminderKey}:${userId}`, channel: 'dm' },
      async () => {
        if (isDryRun()) {
          console.log(`[discord dry run] DM ${userId}:`, JSON.stringify(body))
          return 'dry-run'
        }
        try {
          return (await sendDirectMessage(config, userId, body)).id
        } catch (err) {
          // Closed DMs (50007) won't open by retrying; record them as handled.
          if (err instanceof Error && /\b50007\b/.test(err.message)) {
            console.warn(`Match reminder DM to ${userId} refused (DMs closed).`)
            return 'dms-closed'
          }
          throw err
        }
      }
    )
  }
}

function resultPayload(
  match: LoadedMatch,
  maps: Awaited<ReturnType<typeof loadMaps>>,
  mvp: Awaited<ReturnType<typeof loadMvp>>
) {
  const side = (teamId: string | null) =>
    teamId && teamId === match.teamAId ? 'a' : teamId && teamId === match.teamBId ? 'b' : null
  return matchResultPayload({
    ...match,
    winner: side(match.winnerTeamId),
    maps: maps.map((m) => ({
      ...m,
      forfeit: m.forfeit ? { by: side(m.forfeit.teamId), label: m.forfeit.label } : null,
    })),
    mvp,
    forfeit: match.forfeit
      ? { kind: match.forfeit.kind, by: side(match.forfeit.teamId), reason: match.forfeit.reason }
      : null,
    cardVersion: `${match.status}-${match.scoreA}-${match.scoreB}-${maps.map((m) => `${m.a}.${m.b}${m.forfeit ? 'ff' : ''}`).join('_')}${match.forfeit ? `-${match.forfeit.kind}` : ''}`,
  })
}

async function postVod(match: LoadedMatch, mode: UpsertMode) {
  if (!match.vodUrl) {
    await remove('vods', 'match_vod', match.matchId)
    return
  }
  await post(
    'vods',
    'match_vod',
    match.matchId,
    vodPayload({
      teamA: match.teamA,
      teamB: match.teamB,
      stageLine: vodStageLine(match.stage, match.designation),
      scheduledAt: match.scheduledAt,
      vodUrl: match.vodUrl,
    }),
    { mode }
  )
}

/**
 * #match-results for a completed match. `mode: 'edit'` only refreshes a result
 * already posted (a corrected score), so old matches are never announced late.
 */
export async function postMatchResult(matchId: string, mode: UpsertMode = 'upsert') {
  const match = await loadAnnounceableMatch(matchId)
  if (!match || match.status !== 'completed') return
  const [maps, mvp] = await Promise.all([loadMaps(matchId), loadMvp(matchId)])
  await post('results', 'match_result', matchId, resultPayload(match, maps, mvp), { mode })
  if (match.vodUrl) await postVod(match, 'upsert')
}

/**
 * After an ordinary edit: refresh whatever was already posted for the match,
 * and post the VOD the first time one is added.
 */
export async function refreshMatchPosts(matchId: string) {
  const match = await loadAnnounceableMatch(matchId)
  if (!match) return
  if (match.status === 'completed') {
    const [maps, mvp] = await Promise.all([loadMaps(matchId), loadMvp(matchId)])
    await post('results', 'match_result', matchId, resultPayload(match, maps, mvp), {
      mode: 'edit',
    })
    await postVod(match, 'upsert')
  }
}

// ── Streams ─────────────────────────────────────────────────────────────────

/** A stream was added or edited: #prod-announcements, plus #official-streams once it is live. */
export async function postStreamSaved(streamId: string) {
  const { data: stream } = await supabaseAdmin
    .from('match_streams')
    .select('id, match_id, platform, stream_url, status, metadata')
    .eq('id', streamId)
    .maybeSingle()
  if (!stream) return
  const match = await loadAnnounceableMatch(stream.match_id as string)
  if (!match || match.status === 'cancelled') return

  const input: StreamInput = {
    ...match,
    platform: stream.platform as string,
    streamUrl: stream.stream_url as string,
    displayName: (stream.metadata as { display_name?: string | null } | null)?.display_name ?? null,
  }
  await post('prod', 'stream_added', streamId, streamAddedPayload(input))
  if (stream.status === 'live') {
    await post('streams', 'stream_live', streamId, streamLivePayload(input, streamPingRoleId()))
  } else if (stream.status === 'ended') {
    await post('streams', 'stream_live', streamId, streamEndedPayload(input), { mode: 'edit' })
  }
}

export async function postStreamDeleted(streamId: string) {
  await Promise.all([
    remove('prod', 'stream_added', streamId),
    remove('streams', 'stream_live', streamId),
  ])
}

// ── Teams ───────────────────────────────────────────────────────────────────

/** #team-logos: posted on approval; later name, tag or logo changes edit it. */
export async function postTeamLogo(teamId: string, mode: UpsertMode = 'upsert') {
  const { data: team } = await supabaseAdmin
    .from('teams')
    .select(
      'id, name, tag, logo_path, approval_status, season:seasons!teams_season_id_fkey (id, name, code, is_active, signups_open, starts_on)'
    )
    .eq('id', teamId)
    .maybeSingle()
  if (!team || team.approval_status !== 'approved') return
  const season = one(
    team.season as (SeasonRel & SeasonOpenFields) | (SeasonRel & SeasonOpenFields)[] | null
  )
  // Teams are approved before the season starts, so the upcoming season counts.
  if (!season || !seasonTakesTeamPosts(season)) return
  const origin = siteUrl()
  await post(
    'team_logos',
    'team_logo',
    teamId,
    teamLogoPayload({
      name: team.name as string,
      tag: (team.tag as string | null) ?? null,
      logoUrl: getTeamLogoUrl(team),
      seasonName: season.name ?? null,
      teamUrl: `${origin}/teams/${teamId}`,
    }),
    { mode }
  )
}

// ── Pick'ems ────────────────────────────────────────────────────────────────

type PickemSeason = { id: string; code: string; name: string }

function pickemRef(
  season: PickemSeason,
  event: Pick<PickemEvent, 'title' | 'lockAt' | 'rolling' | 'format'>
): PickemRef {
  const title = event.title?.trim() || `${season.name} ${event.rolling ? 'Predictions' : 'Pick’em'}`
  return {
    siteUrl: siteUrl(),
    seasonCode: season.code,
    title: event.format === 'bracket' ? bracketPickemTitle(title) : title,
    lockAt: event.lockAt,
    rolling: Boolean(event.rolling),
    // A rolling pick'em spans the season, so the page opens the stage being played.
    view: event.format === 'bracket' ? 'playoffs' : event.rolling ? null : 'weekly',
  }
}

/** The season's settings while it is active, else null. */
async function loadActiveSeason(seasonId: string): Promise<{ metadata: unknown } | null> {
  const { data } = await supabaseAdmin
    .from('seasons')
    .select('is_active, metadata')
    .eq('id', seasonId)
    .maybeSingle()
  return data?.is_active ? { metadata: data.metadata } : null
}

export async function postPickemOpened(
  season: PickemSeason,
  event: Pick<PickemEvent, 'id' | 'title' | 'lockAt' | 'rolling' | 'format'>
) {
  const active = await loadActiveSeason(season.id)
  if (!active) return
  await post(
    'announcements',
    'pickem_opened',
    event.id,
    pickemOpenedPayload({
      ...pickemRef(season, event),
      stages: hasStageBrackets(active.metadata),
    })
  )
}

export async function postPickemLocked(
  season: PickemSeason,
  event: Pick<PickemEvent, 'id' | 'title' | 'lockAt' | 'format'> &
    Partial<Pick<PickemEvent, 'rolling'>>
) {
  if (!(await loadActiveSeason(season.id))) return
  await post(
    'announcements',
    'pickem_locked',
    event.id,
    pickemLockedPayload(pickemRef(season, event)),
    {
      mode: 'once',
    }
  )
}

export async function postPickemLockWarning(
  season: PickemSeason,
  event: Pick<PickemEvent, 'id' | 'title' | 'lockAt' | 'format'> &
    Partial<Pick<PickemEvent, 'rolling'>>
) {
  if (!(await loadActiveSeason(season.id))) return
  await post(
    'announcements',
    'pickem_lock_warning',
    `${event.id}:${event.lockAt}`,
    pickemLockWarningPayload(pickemRef(season, event)),
    { mode: 'once' }
  )
}

/**
 * The pick'em went final ("Final now"): the winner(s), the top of the
 * leaderboard and the standings card. Re-scoring edits the post.
 */
export async function postPickemFinal(eventId: string, mode: UpsertMode = 'upsert') {
  const final = await loadPickemFinal(eventId)
  if (!final || final.status !== 'scored' || !(await loadActiveSeason(final.seasonId))) return
  const origin = siteUrl()
  // Changes with the standings, so Discord refetches the card after a correction.
  const version = final.board.map((e) => `${e.rank}.${e.score}`).join('_') || 'empty'
  await post(
    'announcements',
    'pickem_final',
    eventId,
    pickemFinalPayload({
      siteUrl: origin,
      seasonCode: final.seasonCode,
      title: final.format === 'bracket' ? bracketPickemTitle(final.title) : final.title,
      lockAt: null,
      view: final.format === 'bracket' ? 'playoffs' : 'weekly',
      board: final.board,
      imageUrl: `${origin}/og/pickem/${eventId}.png?v=${encodeURIComponent(version)}`,
    }),
    { mode }
  )
}

// ── Weekly standings ────────────────────────────────────────────────────────

const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS

/** Ping @Rivals Player on the weekly standings, like every other announcement. */
const WEEKLY_STANDINGS_PING = true

/**
 * The top performers of the league week that just ended (the post runs on its
 * Monday), so a game on the last day is not lost when the page moves on.
 * Best-effort: the Monday post still goes out if the stats fail to load.
 */
async function loadLastWeekPerformers(
  seasonId: string,
  now: number
): Promise<WeeklyPerformerLine[]> {
  try {
    const week = await loadLeagueWeekPerformers(seasonId, new Date(now - DAY_MS))
    return week.players.map((p) => ({
      name: p.name,
      teamTag: p.team?.tag ?? p.team?.name ?? null,
      mapName: p.mapName,
      acs: p.acs,
      kills: p.kills,
      deaths: p.deaths,
      assists: p.assists,
    }))
  } catch (err) {
    console.error('Failed to load the week’s top performers for the Monday post:', err)
    return []
  }
}

/**
 * The Monday standings post in #rivals-annoucements: the running season's
 * table, each team's movement over the past week, and the standings card.
 * Skipped between seasons and in a week with no standings series (nothing
 * moved). One post per season per `weekKey`, so a rerun never double-posts.
 * Uses the live order (not the page's held one), and once posted, makes it the
 * order the /leaderboard page shows until next week's post.
 */
export async function postWeeklyStandings(weekKey: string, now: number = Date.now()) {
  const standings = await loadStandings()
  const season = standings.season
  if (!season?.id || !season.name) return 'skipped' as const

  const replay = await loadSeasonReplay(season.id)
  if (!replay) return 'skipped' as const
  const seriesThisWeek = seriesPlayedBetween(replay.matches, now - WEEK_MS, now)
  if (seriesThisWeek === 0) return 'skipped' as const

  const before = ranksAsOf(
    replay.teams,
    replay.matches,
    replay.adjustments,
    replay.scoring,
    now - WEEK_MS
  )
  const ranked = standings.rows.filter((r) => r.stats?.rank != null && !r.disbanded)
  if (ranked.length === 0) return 'skipped' as const

  const rows: WeeklyStandingsRow[] = ranked.map((r) => {
    const stats = r.stats!
    const prev = before.get(r.id)
    return {
      rank: stats.rank!,
      name: r.name,
      tag: r.tag,
      wins: stats.series_wins,
      losses: stats.series_losses,
      mapWins: stats.map_wins,
      mapLosses: stats.map_losses,
      roundDiff: stats.round_diff,
      move: prev && prev.played > 0 ? prev.rank - stats.rank! : null,
      group: r.group,
    }
  })

  const topPerformers = await loadLastWeekPerformers(season.id, now)

  const origin = siteUrl()
  // Same version recipe as the /leaderboard page, so Discord shows this week's card.
  const version = cardVersion([
    season.name,
    standings.rows.slice(0, 8).map((r) => [r.id, r.name, r.logo_url, r.stats]),
  ])
  const result = await post(
    'announcements',
    'weekly_standings',
    `${season.id}:${weekKey}`,
    weeklyStandingsPayload({
      siteUrl: origin,
      season: season.name.replace(/\s+/g, ' '),
      rows,
      seriesThisWeek,
      imageUrl: `${origin}/og/leaderboard.png?v=${version}`,
      topPerformers,
    }),
    { mode: 'once', ping: WEEKLY_STANDINGS_PING }
  )
  // The /leaderboard page holds this order until the next weekly post.
  if (result === 'posted') await saveAnnouncedOrder(season.id, standings.rows)
  return result
}

/**
 * The Monday post for the stages after the regular season, which move no
 * standings: the past week's Swiss, LCQ, Grudge Match and playoff results, who
 * advanced, and the week's matches. Skipped in a week without such a result.
 * `withStandings` is a week where the two overlap: the standings post, sent
 * just before, already pinged and listed the top performers.
 */
export async function postWeeklyPostSeason(
  weekKey: string,
  { withStandings = false, now = Date.now() }: { withStandings?: boolean; now?: number } = {}
) {
  const standings = await loadStandings()
  const season = standings.season
  if (!season?.id || !season.name) return 'skipped' as const

  const week = postSeasonWeek(standings.stageBrackets, standings.bracket, now, WEEK_MS)
  if (week.stages.length === 0) return 'skipped' as const

  // The rolling pick'em takes the stages, not the playoff bracket.
  const nextStage = week.upcoming.find((m) => m.key !== 'playoffs')?.key
  const [pickemUrl, topPerformers] = await Promise.all([
    nextStage ? rollingPickemUrl(season.id, nextStage) : null,
    withStandings ? [] : loadLastWeekPerformers(season.id, now),
  ])
  const teams: Record<string, TeamRef> = { ...standings.bracket?.teams }
  for (const { id, name, tag } of standings.rows) teams[id] = { name, tag }

  return post(
    'announcements',
    'weekly_post_season',
    `${season.id}:${weekKey}`,
    weeklyPostSeasonPayload({
      siteUrl: siteUrl(),
      season: season.name.replace(/\s+/g, ' '),
      week,
      teams,
      pickemUrl,
      topPerformers,
    }),
    { mode: 'once', ping: WEEKLY_STANDINGS_PING && !withStandings }
  )
}

// ── Admin alerts ────────────────────────────────────────────────────────────

/** One post per queued item in the private staff channel. */
export async function postAdminAlert(itemId: string, alert: AdminAlert) {
  if (alert.kind === 'match_report' && !alert.matchLabel) {
    const { data } = await supabaseAdmin
      .from('matches')
      .select(
        'team_a:teams!matches_team_a_id_fkey (id, name, tag), team_b:teams!matches_team_b_id_fkey (id, name, tag)'
      )
      .eq('id', alert.matchId)
      .maybeSingle()
    const a = one(data?.team_a as TeamRel | TeamRel[] | null)
    const b = one(data?.team_b as TeamRel | TeamRel[] | null)
    alert = { ...alert, matchLabel: `${a?.name || 'TBD'} vs ${b?.name || 'TBD'}` }
  }
  await post('admin', `admin_${alert.kind}`, itemId, adminAlertPayload(alert, siteUrl()), {
    mode: 'once',
  })
}

// ── #rivals-changelog ───────────────────────────────────────────────────────

/**
 * Posts what changed in the public rulebook or FAQ after an admin saves it.
 * Silent until the document is published, and for saves that change only
 * hidden drafts. Each save is a new post (a changelog keeps its history).
 */
export function announceSiteContentChanges<K extends SiteContentKey>(
  key: K,
  before: SiteContentDocuments[K] | null,
  after: SiteContentDocuments[K]
): void {
  const url = webhookUrlFor('changelog')
  if (!url) return
  const payloads = changelogPayloads(key, diffSiteContent(key, before, after), siteUrl())
  if (payloads.length === 0) return
  inBackground(`${key} changelog`, async () => {
    // In order: a failed part stops the rest so the post never reads out of sequence.
    for (const payload of payloads) {
      if (!(await executeWebhook(url, payload, webhookOptions()))) break
    }
  })
}

// ── Articles ────────────────────────────────────────────────────────────────

/**
 * Announces an article the first time it is published. Keyed by the article
 * id, so later saves, and unpublishing then republishing, never post again.
 */
export function announceArticlePublished(article: {
  id: string
  slug: string
  title: string
  summary: string
  status: string
  coverUrl: string | null
  author: { name: string } | null
}): void {
  if (article.status !== 'published') return
  if (!webhookUrlFor('articles')) return
  inBackground(`article ${article.id}`, () =>
    post(
      'articles',
      'article_published',
      article.id,
      articlePublishedPayload({
        title: article.title,
        summary: article.summary,
        url: `${siteUrl()}/articles/${encodeURIComponent(article.slug)}`,
        coverUrl: article.coverUrl,
        authorName: article.author?.name ?? null,
      }),
      { mode: 'once' }
    )
  )
}
