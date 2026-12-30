import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { resolveTargetSeasonId } from '#lib/server/seasons/resolve.ts'
import { dropOverspentPredictions } from '#lib/server/predictions.ts'
import { notifyMatchCancelled, notifyMatchScheduled } from '#lib/server/notifications/events.ts'
import { matchUrl } from '#lib/server/discord-events/plan.ts'
import { removeMatchFromDiscord, syncMatchToDiscord } from '#lib/server/discord-events/sync.ts'
import { inBackground, pingMatchTeams, postStreamSaved } from '#lib/server/discord/announce.ts'
import { linkThreadToMatch, saveCursor } from './thread-sync'
import {
  clearReview,
  readReview,
  vetoUrl,
  type CreatorTeam,
  type DiscordReview,
  type StreamLink,
} from './review'
import type { CancellableMatch } from './cancel'

/**
 * Thread-first scheduling, the database part: `/create-match`, the staff
 * review buttons and `/stream`. See ./review.ts for the flow.
 */

/** The approved active-season teams, by id. */
export async function loadSeasonTeam(teamId: string): Promise<CreatorTeam | null> {
  const seasonId = await resolveTargetSeasonId(undefined)
  if (!seasonId) return null
  const { data } = await supabaseAdmin
    .from('teams')
    .select('id, name')
    .eq('id', teamId)
    .eq('season_id', seasonId)
    .eq('approval_status', 'approved')
    .maybeSingle()
  return (data as CreatorTeam | null) ?? null
}

/**
 * The active-season teams a site profile is rostered on. Memberships stay
 * active across seasons, so they're scoped through the team's season.
 */
export async function loadRosteredTeams(profileId: string | null): Promise<CreatorTeam[]> {
  if (!profileId) return []
  const seasonId = await resolveTargetSeasonId(undefined)
  if (!seasonId) return []
  const { data, error } = await supabaseAdmin
    .from('team_memberships')
    .select('team:teams!inner (id, name, season_id, approval_status)')
    .eq('profile_id', profileId)
    .eq('is_active', true)
    .is('left_at', null)
    .eq('team.season_id', seasonId)
    .eq('team.approval_status', 'approved')
  if (error) throw new Error(`Failed to load the player's teams: ${error.message}`)
  const teams = (data ?? []).flatMap((row) => {
    const team = (row as { team: CreatorTeam | CreatorTeam[] | null }).team
    return Array.isArray(team) ? team : team ? [team] : []
  })
  const byId = new Map(teams.map((t) => [t.id, { id: t.id, name: t.name }]))
  return [...byId.values()]
}

/** The match a thread is linked to, with what deciding a new link needs. */
export async function loadThreadMatchState(
  matchId: string
): Promise<{ id: string; status: string | null; pairing: string } | null> {
  const { data } = await supabaseAdmin
    .from('matches')
    .select(
      `id, status,
       team_a:teams!matches_team_a_id_fkey (name),
       team_b:teams!matches_team_b_id_fkey (name)`
    )
    .eq('id', matchId)
    .maybeSingle()
  if (!data) return null
  const name = (rel: unknown) =>
    (Array.isArray(rel) ? rel[0]?.name : (rel as { name?: string } | null)?.name) ?? 'TBD'
  return {
    id: data.id as string,
    status: (data.status as string | null) ?? null,
    pairing: `${name(data.team_a)} vs ${name(data.team_b)}`,
  }
}

/**
 * Create the match, link it to the thread, and bring the rest up to date as
 * the admin editor does: the Discord event and, with a time, the rosters'
 * notifications and the schedule post. A player's match is flagged for
 * review; it's on the site either way.
 */
export async function createThreadMatch(input: {
  threadId: string
  teamA: CreatorTeam
  teamB: CreatorTeam
  bestOf: 3 | 5
  /** Left out of the group standings, and players may cancel it (see ./cancel.ts). */
  outOfGroup: boolean
  scheduledAt: string | null
  creatorDiscordId: string | null
  creatorProfileId: string | null
  needsReview: boolean
  origin: string
}): Promise<string> {
  const seasonId = await resolveTargetSeasonId(undefined)
  const now = new Date().toISOString()
  const review: DiscordReview | null = input.needsReview
    ? { match: { by: input.creatorDiscordId, at: now } }
    : null
  const { data, error } = await supabaseAdmin
    .from('matches')
    .insert({
      status: 'scheduled',
      approval_status: 'approved',
      best_of: input.bestOf,
      scheduled_at: input.scheduledAt,
      team_a_id: input.teamA.id,
      team_b_id: input.teamB.id,
      season_id: seasonId,
      submitted_by_profile_id: input.creatorProfileId,
      approved_by_profile_id: input.needsReview ? null : input.creatorProfileId,
      approved_at: now,
      discord_review: review,
      ...(input.outOfGroup ? { metadata: { out_of_group: true } } : {}),
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`Failed to create the match: ${error?.message}`)
  const matchId = data.id as string

  await dropOverspentPredictions(matchId)
  await linkThreadToMatch(input.threadId, matchId)
  if (input.scheduledAt)
    await notifyMatchScheduled(matchId, input.creatorProfileId, { pingTeams: false })
  inBackground('new match ping', () =>
    pingMatchTeams(matchId, {
      kind: 'created',
      url: matchUrl(input.origin, matchId),
      vetoUrl: vetoUrl(input.origin, matchId),
      scheduledAt: input.scheduledAt,
    })
  )
  await syncMatchToDiscord(matchId, input.origin)
  return matchId
}

export async function loadReview(matchId: string): Promise<DiscordReview | null> {
  const { data } = await supabaseAdmin
    .from('matches')
    .select('discord_review')
    .eq('id', matchId)
    .maybeSingle()
  return data ? readReview(data.discord_review) : null
}

/** Mark part (or all) of a match's review done. */
export async function settleReview(
  matchId: string,
  part: keyof DiscordReview | 'all',
  reviewerProfileId: string | null
): Promise<void> {
  const { data } = await supabaseAdmin
    .from('matches')
    .select('discord_review')
    .eq('id', matchId)
    .maybeSingle()
  if (!data) return
  const update: Record<string, unknown> = { discord_review: clearReview(data.discord_review, part) }
  if ((part === 'match' || part === 'all') && reviewerProfileId) {
    update.approved_by_profile_id = reviewerProfileId
    update.approved_at = new Date().toISOString()
  }
  const { error } = await supabaseAdmin.from('matches').update(update).eq('id', matchId)
  if (error) throw new Error(`Failed to save the review: ${error.message}`)
}

/** Record a time set from a thread by a player, for staff to review. */
export async function flagTimeForReview(
  matchId: string,
  entry: { by: string | null; from: string | null; to: string | null }
): Promise<void> {
  const current = await loadReview(matchId)
  const previous = current?.time
  const review: DiscordReview = {
    ...(current ?? {}),
    // Several changes in a row revert to the time before the first one.
    time: { ...entry, from: previous ? previous.from : entry.from, at: new Date().toISOString() },
  }
  const { error } = await supabaseAdmin
    .from('matches')
    .update({ discord_review: review })
    .eq('id', matchId)
  if (error) throw new Error(`Failed to flag the time for review: ${error.message}`)
}

/**
 * Staff rejected a match created from a thread: it comes off the site and
 * Discord, and the thread stays open (unlinked) for a corrected
 * `/create-match`. Only a match nothing has been played in can go.
 */
export async function removeThreadMatch(
  matchId: string,
  threadId: string,
  origin: string
): Promise<'removed' | 'played'> {
  const { data } = await supabaseAdmin
    .from('matches')
    .select('status, team_a_score, team_b_score')
    .eq('id', matchId)
    .maybeSingle()
  if (!data) return 'removed'
  if (data.status === 'completed' || data.status === 'live') return 'played'
  const { count } = await supabaseAdmin
    .from('match_maps')
    .select('id', { count: 'exact', head: true })
    .eq('match_id', matchId)
  if ((count ?? 0) > 0) return 'played'

  await removeMatchFromDiscord(matchId, origin)
  const { error: unlinkError } = await supabaseAdmin
    .from('discord_posts')
    .delete()
    .eq('kind', 'match_thread')
    .eq('channel', 'scheduling')
    .eq('thread_id', threadId)
  if (unlinkError) throw new Error(`Failed to unlink the thread: ${unlinkError.message}`)
  await saveCursor({ thread_id: threadId, match_id: null, team_ids: null })
  const { error } = await supabaseAdmin.from('matches').delete().eq('id', matchId)
  if (error) throw new Error(`Failed to remove the match: ${error.message}`)
  return 'removed'
}

/**
 * Make `link` the match's primary stream: it replaces the current primary
 * stream's link, or is added as the primary. The Discord event's location
 * follows a Twitch link.
 */
export async function setThreadStream(
  matchId: string,
  link: StreamLink,
  origin: string
): Promise<void> {
  const { data: streams, error: loadError } = await supabaseAdmin
    .from('match_streams')
    .select('id, is_primary, metadata')
    .eq('match_id', matchId)
  if (loadError) throw new Error(`Failed to load streams: ${loadError.message}`)
  const rows = (streams ?? []) as Array<{
    id: string
    is_primary: boolean
    metadata: Record<string, unknown> | null
  }>
  const primary = rows.find((s) => s.is_primary) ?? (rows.length === 1 ? rows[0] : undefined)

  let streamId: string
  if (primary) {
    const { error } = await supabaseAdmin
      .from('match_streams')
      .update({
        platform: link.platform,
        stream_url: link.url,
        is_primary: true,
        metadata: { ...(primary.metadata ?? {}), source: 'discord_thread' },
      })
      .eq('id', primary.id)
    if (error) throw new Error(`Failed to save the stream: ${error.message}`)
    streamId = primary.id
  } else {
    const { data, error } = await supabaseAdmin
      .from('match_streams')
      .insert({
        match_id: matchId,
        platform: link.platform,
        stream_url: link.url,
        status: 'scheduled',
        is_primary: true,
        metadata: { source: 'discord_thread' },
      })
      .select('id')
      .single()
    if (error || !data) throw new Error(`Failed to save the stream: ${error?.message}`)
    streamId = data.id as string
  }
  await syncMatchToDiscord(matchId, origin)
  inBackground('stream added', () => postStreamSaved(streamId))
}

/** What `/cancel-match` needs to decide whether this match can go. */
export async function loadCancellableMatch(matchId: string): Promise<CancellableMatch | null> {
  const [{ data }, { count }] = await Promise.all([
    supabaseAdmin
      .from('matches')
      .select(
        `id, status, approval_status, metadata, team_a_id, team_b_id, scheduled_at,
         team_a:teams!matches_team_a_id_fkey (name),
         team_b:teams!matches_team_b_id_fkey (name)`
      )
      .eq('id', matchId)
      .maybeSingle(),
    supabaseAdmin
      .from('match_maps')
      .select('id', { count: 'exact', head: true })
      .eq('match_id', matchId),
  ])
  if (!data) return null
  const name = (rel: unknown) =>
    (Array.isArray(rel) ? rel[0]?.name : (rel as { name?: string } | null)?.name) ?? 'TBD'
  const metadata = data.metadata as Record<string, unknown> | null
  return {
    pairing: `${name(data.team_a)} vs ${name(data.team_b)}`,
    status: (data.status as string | null) ?? null,
    approval_status: (data.approval_status as string | null) ?? null,
    outOfGroup: metadata?.out_of_group === true,
    teamIds: [data.team_a_id, data.team_b_id].filter((id): id is string => Boolean(id)),
    mapCount: count ?? 0,
    scheduledAt: (data.scheduled_at as string | null) ?? null,
  }
}

/**
 * Cancel a match from its thread, as the admin editor's Cancel does: the
 * match stays on the site marked cancelled, the rosters hear about it, the
 * Discord event goes and the thread closes on the next sync. Only an
 * unplayed match gets here, so standings and stats have nothing to redo.
 */
export async function cancelThreadMatch(input: {
  matchId: string
  actorProfileId: string | null
  reason: string
  origin: string
}): Promise<void> {
  const { data } = await supabaseAdmin
    .from('matches')
    .select('metadata')
    .eq('id', input.matchId)
    .maybeSingle()
  const metadata = { ...((data?.metadata as Record<string, unknown> | null) ?? {}) }
  if (input.reason) metadata.cancel_reason = input.reason
  metadata.cancelled_from = 'discord'
  const { error } = await supabaseAdmin
    .from('matches')
    .update({ status: 'cancelled', discord_review: null, metadata })
    .eq('id', input.matchId)
  if (error) throw new Error(`Failed to cancel the match: ${error.message}`)

  await notifyMatchCancelled(input.matchId, input.actorProfileId)
  await syncMatchToDiscord(input.matchId, input.origin)
}
