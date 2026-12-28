import type { PingTeam } from '#lib/server/discord/team-pings.ts'
import { env } from '#lib/server/env.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { resolveTargetSeasonId } from '#lib/server/seasons/resolve.ts'
import { loadVetoImportState, updateImportedVeto } from '#lib/server/matches/veto.ts'
import { importedVetoLines, type VetoRun } from '#lib/matches/veto.ts'
import {
  discordConfig,
  editMessage,
  listActiveThreads,
  listMessages,
  sendMessage,
  updateThread,
  type DiscordConfig,
  type DiscordThread,
} from '#lib/server/discord-events/api.ts'
import { eachLimit } from '#lib/server/each-limit.ts'
import { loadActiveSeasonTeams, siteOrigin } from '#lib/server/discord-events/sync.ts'
import { matchUrl, parseMatchTitle } from '#lib/server/discord-events/plan.ts'
import {
  ORPHAN_GRACE_MS,
  latestVeto,
  linkedMessage,
  matchRemovedMessage,
  messagesSince,
  opponentChangedMessage,
  pickMatchForThread,
  resultLine,
  planVeto,
  sameLines,
  threadCloseReason,
  threadClosedMessage,
  threadTitle,
  vetoHash,
  vetoPromptClosed,
  vetoPromptMessage,
  vetoSavedMessage,
  type NewThreadMatch,
} from './threads'
import type { ShorthandContext } from './shorthand-veto'
import { resolveVetoPool } from '#lib/seasons/mapPool.ts'

/**
 * Match scheduling threads, run with the minute sync. Players open the
 * threads themselves (matches are scheduled freely, usually with
 * `/create-match` inside the thread); the bot never opens one.
 * 1. link threads people opened in the scheduling forum to their match by title;
 * 2. in each linked thread, notice an opponent swapped on the match, close the
 *    thread once the match is over, and copy a veto posted there onto the match;
 * 3. close deleted matches' threads nobody gave a new match in time.
 *
 * The thread ↔ match link is a `discord_posts` row (kind 'match_thread',
 * channel 'scheduling'), the row the announcement webhooks read to know which
 * thread to post a match's updates into. `discord_thread_vetoes` remembers,
 * per thread, the veto the bot last saved and any open "Update veto?" prompt.
 * The prompt's buttons are answered in ./interactions.ts.
 */

const POSTS = 'discord_posts'
const CURSORS = 'discord_thread_vetoes'
/** Linked threads read at the same time. */
const THREADS_AT_ONCE = 4
/**
 * When a thread has no new messages (`last_message_id` unchanged), wait this
 * long before re-reading its messages to catch in-place edits. New messages
 * are still picked up immediately on the next minute sync.
 */
const UNCHANGED_EDIT_RECHECK_MS = 5 * 60_000

/** The forum channel teams schedule in, or null when thread sync is off. */
export function schedulingForumId(): string | null {
  return env.DISCORD_SCHEDULING_FORUM_ID?.trim() || null
}

type ThreadTeam = PingTeam & { tag: string | null }
type TeamRel = ThreadTeam | ThreadTeam[] | null
type SeasonRel = { metadata: Record<string, unknown> | null }

type MatchRow = {
  id: string
  status: string | null
  scheduled_at: string | null
  best_of: number | null
  ended_at: string | null
  updated_at: string | null
  team_a_score: number | null
  team_b_score: number | null
  team_a: TeamRel
  team_b: TeamRel
  season?: SeasonRel | SeasonRel[] | null
  metadata?: Record<string, unknown> | null
  veto_run?: VetoRun | null
  veto_revision?: number | null
}

const MATCH_COLUMNS = `id, status, scheduled_at, best_of, ended_at, updated_at,
  team_a_score, team_b_score,
  team_a:teams!matches_team_a_id_fkey (id, name, tag, discord_role_id),
  team_b:teams!matches_team_b_id_fkey (id, name, tag, discord_role_id)`

type LoadedMatch = NewThreadMatch & {
  ended_at: string | null
  updated_at: string | null
  team_a_score: number | null
  team_b_score: number | null
  team_a: ThreadTeam | null
  team_b: ThreadTeam | null
  /** The season's veto maps: rotated-out ones stay on the season but aren't vetoed. */
  vetoPool: string[]
  /** Batch-loaded veto import state, avoiding an N+1 query per linked thread. */
  vetoState?: {
    source: 'site' | 'legacy'
    lines: string[]
    metadata: Record<string, unknown> | null
    revision: number | null
  }
}

function toMatch(row: MatchRow): LoadedMatch {
  const hasVetoFields = 'veto_revision' in row && row.veto_revision !== undefined
  return {
    id: row.id,
    status: row.status,
    scheduled_at: row.scheduled_at,
    best_of: row.best_of,
    ended_at: row.ended_at,
    updated_at: row.updated_at,
    team_a_score: row.team_a_score,
    team_b_score: row.team_b_score,
    team_a: one(row.team_a),
    team_b: one(row.team_b),
    vetoPool: resolveVetoPool(one(row.season)?.metadata),
    ...(hasVetoFields
      ? {
          vetoState: {
            source: row.veto_run ? 'site' : 'legacy',
            lines: importedVetoLines(row.metadata ?? null),
            metadata: row.metadata ?? null,
            revision: row.veto_revision ?? null,
          },
        }
      : {}),
  }
}

function one<T>(rel: T | T[] | null | undefined): T | null {
  if (!rel) return null
  return Array.isArray(rel) ? (rel[0] ?? null) : rel
}

/** The active season's scheduled and live matches, soonest first. */
export async function loadOpenMatches(): Promise<LoadedMatch[]> {
  const seasonId = await resolveTargetSeasonId(undefined)
  if (!seasonId) return []
  const { data, error } = await supabaseAdmin
    .from('matches')
    .select(MATCH_COLUMNS)
    .eq('season_id', seasonId)
    .eq('approval_status', 'approved')
    .in('status', ['scheduled', 'live'])
    .order('scheduled_at', { ascending: true, nullsFirst: false })
  if (error) throw new Error(`Failed to load matches: ${error.message}`)
  return ((data ?? []) as unknown as MatchRow[]).map(toMatch)
}

/** These matches as they are now, whatever their status; deleted ones are missing. */
async function loadMatchesById(ids: string[]): Promise<Map<string, LoadedMatch>> {
  if (ids.length === 0) return new Map()
  const { data, error } = await supabaseAdmin
    .from('matches')
    .select(
      `${MATCH_COLUMNS}, metadata, veto_run, veto_revision, season:seasons!matches_season_id_fkey (metadata)`
    )
    .in('id', ids)
  if (error) throw new Error(`Failed to load matches: ${error.message}`)
  return new Map(((data ?? []) as unknown as MatchRow[]).map((row) => [row.id, toMatch(row)]))
}

/**
 * Point a thread at a match. A thread belongs to one match, so any link it had
 * to another match is dropped; a match likewise has one thread, so this
 * replaces the match's previous thread. A thread waiting for a replacement
 * match stops waiting, and its remembered pairing is cleared so a hand-picked
 * link doesn't read as an opponent change.
 */
export async function linkThreadToMatch(threadId: string, matchId: string): Promise<void> {
  await saveCursor({ thread_id: threadId, team_ids: null, orphaned_at: null, closed_at: null })
  const { error: dropError } = await supabaseAdmin
    .from(POSTS)
    .delete()
    .eq('kind', 'match_thread')
    .eq('channel', 'scheduling')
    .eq('thread_id', threadId)
    .neq('subject_id', matchId)
  if (dropError) throw new Error(`Failed to unlink thread: ${dropError.message}`)

  const { error } = await supabaseAdmin.from(POSTS).upsert(
    {
      kind: 'match_thread',
      subject_id: matchId,
      channel: 'scheduling',
      message_id: threadId,
      thread_id: threadId,
    },
    { onConflict: 'kind,subject_id,channel' }
  )
  if (error) throw new Error(`Failed to link thread: ${error.message}`)
}

export type ThreadSyncReport = {
  configured: boolean
  linked: number
  /** Threads locked because their match is over or gone. */
  closed: number
  /** Vetoes saved onto a match (first logs and confirmed updates). */
  vetoes: number
  /** "Update veto?" prompts posted or refreshed. */
  prompts: number
  errors: string[]
}

export type CursorRow = {
  thread_id: string
  match_id: string | null
  last_message_id: string | null
  imported_lines: string[] | null
  pending_lines: string[] | null
  pending_hash: string | null
  pending_message_id: string | null
  pending_author_id: string | null
  dismissed_lines: string[] | null
  team_ids: string[] | null
  since_message_id: string | null
  created_by_bot: boolean
  orphaned_at: string | null
  closed_at: string | null
  updated_at?: string | null
}

const CURSOR_COLUMNS =
  'thread_id, match_id, last_message_id, imported_lines, pending_lines, pending_hash, pending_message_id, pending_author_id, dismissed_lines, team_ids, since_message_id, created_by_bot, orphaned_at, closed_at, updated_at'

/** Cursor columns cleared when a prompt is answered or withdrawn. */
export const NO_PROMPT = {
  pending_lines: null,
  pending_hash: null,
  pending_message_id: null,
  pending_author_id: null,
}

export async function loadCursor(threadId: string): Promise<CursorRow | null> {
  const { data } = await supabaseAdmin
    .from(CURSORS)
    .select(CURSOR_COLUMNS)
    .eq('thread_id', threadId)
    .maybeSingle()
  return (data as CursorRow | null) ?? null
}

export async function saveCursor(row: Partial<CursorRow> & { thread_id: string }) {
  const { error } = await supabaseAdmin
    .from(CURSORS)
    .upsert({ ...row, updated_at: new Date().toISOString() })
  if (error) throw new Error(`Failed to save thread state: ${error.message}`)
}

/** The match's teams and its season's map pool, for reading a hand-typed veto. */
function shorthandContext({ team_a, team_b, vetoPool }: LoadedMatch): ShorthandContext | undefined {
  if (!team_a || !team_b) return undefined
  return { teams: [team_a, team_b], mapPool: vetoPool.length > 0 ? vetoPool : null }
}

export async function runThreadSync(
  config: DiscordConfig,
  requestOrigin: string
): Promise<ThreadSyncReport> {
  const report: ThreadSyncReport = {
    configured: false,
    linked: 0,
    closed: 0,
    vetoes: 0,
    prompts: 0,
    errors: [],
  }
  const forumId = schedulingForumId()
  if (!forumId) return report
  report.configured = true
  const origin = siteOrigin(requestOrigin)
  const now = new Date()

  const [allThreads, postsResult, orphanResult, matches] = await Promise.all([
    listActiveThreads(config),
    supabaseAdmin
      .from(POSTS)
      .select('subject_id, thread_id')
      .eq('kind', 'match_thread')
      .eq('channel', 'scheduling'),
    supabaseAdmin
      .from(CURSORS)
      .select(CURSOR_COLUMNS)
      .not('orphaned_at', 'is', null)
      .is('closed_at', null),
    loadOpenMatches(),
  ])
  if (postsResult.error)
    throw new Error(`Failed to load thread links: ${postsResult.error.message}`)
  if (orphanResult.error) throw new Error(`Failed to load threads: ${orphanResult.error.message}`)
  const threads = allThreads.filter((t) => t.parent_id === forumId)
  const orphans = (orphanResult.data ?? []) as CursorRow[]
  const orphanIds = new Set(orphans.map((o) => o.thread_id))

  const matchByThread = new Map<string, string>()
  const claimed = new Set<string>()
  let leftoverClaims = false
  type PostRow = { subject_id: string; thread_id: string | null }
  for (const row of (postsResult.data ?? []) as PostRow[]) {
    if (!row.thread_id) {
      // A claim from when the bot opened threads itself, never filled.
      leftoverClaims = true
      continue
    }
    matchByThread.set(row.thread_id, row.subject_id)
    claimed.add(row.subject_id)
  }
  if (leftoverClaims) {
    await supabaseAdmin
      .from(POSTS)
      .delete()
      .eq('kind', 'match_thread')
      .eq('channel', 'scheduling')
      .is('thread_id', null)
  }

  // 1. Threads people opened, linked by title ("Team A vs Team B"), with a confirmation.
  const unlinked = threads.filter((t) => !matchByThread.has(t.id) && !orphanIds.has(t.id))
  if (unlinked.length > 0) {
    const teams = await loadActiveSeasonTeams()
    for (const thread of unlinked) {
      const pair = parseMatchTitle(thread.name, teams)
      if (!pair) continue
      const match = pickMatchForThread(pair, matches, claimed, now)
      if (!match) continue
      try {
        await linkThreadToMatch(thread.id, match.id)
        matchByThread.set(thread.id, match.id)
        claimed.add(match.id)
        report.linked++
        const pairing = `${match.team_a?.name ?? 'TBD'} vs ${match.team_b?.name ?? 'TBD'}`
        await sendMessage(config, thread.id, linkedMessage(pairing, matchUrl(origin, match.id)))
      } catch (err) {
        report.errors.push(`thread ${thread.id}: ${(err as Error).message}`)
      }
    }
  }

  // 2. Linked threads: opponent changes, closing finished matches, then vetoes.
  // Every linked thread is read each run, not just ones with new messages, so
  // an edited log is noticed too.
  const linked = threads.filter((t) => matchByThread.has(t.id))
  if (linked.length > 0) {
    const [{ data: cursorRows }, linkedMatches] = await Promise.all([
      supabaseAdmin
        .from(CURSORS)
        .select(CURSOR_COLUMNS)
        .in(
          'thread_id',
          linked.map((t) => t.id)
        ),
      loadMatchesById([...new Set(linked.map((t) => matchByThread.get(t.id)!))]),
    ])
    const cursors = new Map(((cursorRows ?? []) as CursorRow[]).map((c) => [c.thread_id, c]))

    // Each thread has its own rate limit at Discord, so a few can be read at once.
    await eachLimit(linked, THREADS_AT_ONCE, async (thread) => {
      const matchId = matchByThread.get(thread.id)!
      const match = linkedMatches.get(matchId) ?? null
      try {
        if (!match) {
          // Deleted without going through the site's delete, which hands the thread on first.
          await orphanThread(config, thread.id)
          return
        }
        const reason = threadCloseReason(match)
        if (reason) {
          await closeThread(config, thread.id, reason, matchUrl(origin, matchId), resultLine(match))
          report.closed++
          return
        }
        const cursor = await syncPairing(config, thread, match, cursors.get(thread.id), origin)
        await syncThreadVeto(
          config,
          thread.id,
          thread.last_message_id ?? null,
          match,
          cursor,
          origin,
          report
        )
      } catch (err) {
        report.errors.push(`thread ${thread.id}: ${(err as Error).message}`)
      }
    })
  }

  // 3. Deleted matches' threads that no new match was created or linked in, in time.
  for (const orphan of orphans) {
    if (!orphan.orphaned_at) continue
    if (now.getTime() - new Date(orphan.orphaned_at).getTime() < ORPHAN_GRACE_MS) continue
    try {
      await closeThread(config, orphan.thread_id, 'removed', null)
      report.closed++
    } catch (err) {
      report.errors.push(`thread ${orphan.thread_id} close: ${(err as Error).message}`)
    }
  }

  return report
}

/**
 * Keep the thread in step with its match's teams. An opponent swapped on the
 * match is announced to both teams, and the veto starts over: one the bot
 * copied onto the match is taken off it, and only messages from here on count.
 * A team renamed on the site renames a thread the bot opened.
 * Returns the thread's state as it now stands.
 */
async function syncPairing(
  config: DiscordConfig,
  thread: DiscordThread,
  match: LoadedMatch,
  stored: CursorRow | undefined,
  origin: string
): Promise<CursorRow | undefined> {
  const current = teamIdsOf(match)
  const previous = Array.isArray(stored?.team_ids) ? stored.team_ids : null
  const rename = stored?.created_by_bot === true && thread.name !== threadTitle(match)
  if (rename) await updateThread(config, thread.id, { name: threadTitle(match) })

  if (!previous || sameTeams(previous, current)) {
    if (previous) return stored
    // First look at this thread's pairing: remember it.
    await saveCursor({ thread_id: thread.id, team_ids: current })
    return stored ? { ...stored, team_ids: current } : undefined
  }

  const cursor = stored?.match_id === match.id ? stored : undefined
  await clearPreviousPairingVeto(match.id, cursor?.imported_lines)

  const removed = await teamNames(previous.filter((id) => !current.includes(id)))
  const notice = await sendMessage(
    config,
    thread.id,
    opponentChangedMessage(removed, match, matchUrl(origin, match.id))
  )

  if (cursor?.pending_message_id) {
    await editMessage(
      config,
      thread.id,
      cursor.pending_message_id,
      vetoPromptClosed('withdrawn', null)
    ).catch(() => null)
  }
  const reset = {
    match_id: match.id,
    team_ids: current,
    since_message_id: notice.id,
    imported_lines: null,
    dismissed_lines: null,
    ...NO_PROMPT,
  }
  await saveCursor({ thread_id: thread.id, ...reset })
  return stored ? { ...stored, ...reset } : undefined
}

/** Keep the old cursor until the bot's log is gone or another source owns it. */
export async function clearPreviousPairingVeto(
  matchId: string,
  imported: string[] | null | undefined
) {
  if (!imported?.length) return
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await loadVetoImportState(matchId)
    if (!current || current.source === 'site' || !sameLines(current.lines, imported)) return
    if (await updateImportedVeto(matchId, current, [])) return
  }
  throw new Error(
    "The previous pairing's veto changed during cleanup. Will retry on the next sync."
  )
}

/** Post why, then lock and archive the thread; the sync stops reading it. */
async function closeThread(
  config: DiscordConfig,
  threadId: string,
  reason: 'completed' | 'cancelled' | 'removed',
  url: string | null,
  result: string | null = null
) {
  await sendMessage(config, threadId, threadClosedMessage(reason, url, result)).catch(() => null)
  await updateThread(config, threadId, { archived: true, locked: true })
  await saveCursor({ thread_id: threadId, closed_at: new Date().toISOString() })
}

/**
 * The thread's match is gone: keep the thread open for a while so the teams
 * can `/create-match` (or staff `/link-match`) a replacement in it, and say so
 * in the thread. Its link row goes, so the announcement webhooks don't post
 * into it meanwhile; unclaimed, it's locked after `ORPHAN_GRACE_MS`.
 */
async function orphanThread(config: DiscordConfig, threadId: string) {
  // Read before the cursor forgets them: the match itself may already be gone.
  const teams = await threadTeams(threadId)
  await saveCursor({
    thread_id: threadId,
    match_id: null,
    team_ids: null,
    orphaned_at: new Date().toISOString(),
    ...NO_PROMPT,
  })
  const { error } = await supabaseAdmin
    .from(POSTS)
    .delete()
    .eq('kind', 'match_thread')
    .eq('channel', 'scheduling')
    .eq('thread_id', threadId)
  if (error) throw new Error(`Failed to unlink thread: ${error.message}`)
  await sendMessage(config, threadId, matchRemovedMessage(teams))
}

/**
 * Call before deleting a match: its thread waits for a replacement match
 * instead of going quiet. Never throws.
 */
export async function orphanMatchThread(matchId: string): Promise<void> {
  const config = discordConfig()
  if (!config || !schedulingForumId()) return
  try {
    const { data: link } = await supabaseAdmin
      .from(POSTS)
      .select('thread_id')
      .eq('kind', 'match_thread')
      .eq('channel', 'scheduling')
      .eq('subject_id', matchId)
      .maybeSingle()
    const threadId = (link as { thread_id: string | null } | null)?.thread_id
    if (!threadId) return
    await orphanThread(config, threadId)
  } catch (err) {
    console.error(`Discord thread hand-off failed for match ${matchId}:`, err)
  }
}

function teamIdsOf(match: Pick<NewThreadMatch, 'team_a' | 'team_b'>): string[] {
  return [match.team_a?.id, match.team_b?.id].filter((id): id is string => Boolean(id))
}

function sameTeams(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id))
}

/** The teams a thread was last about. Best effort: a failed read only means no ping. */
async function threadTeams(threadId: string): Promise<PingTeam[]> {
  const { data: cursor } = await supabaseAdmin
    .from(CURSORS)
    .select('team_ids')
    .eq('thread_id', threadId)
    .maybeSingle()
  const ids = (cursor as Pick<CursorRow, 'team_ids'> | null)?.team_ids
  if (!Array.isArray(ids) || ids.length === 0) return []
  const { data } = await supabaseAdmin
    .from('teams')
    .select('id, name, discord_role_id')
    .in('id', ids)
  return data ?? []
}

async function teamNames(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const { data } = await supabaseAdmin.from('teams').select('id, name').in('id', ids)
  const byId = new Map(((data ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t]))
  return ids.map((id) => byId.get(id)?.name ?? 'the previous team')
}

async function syncThreadVeto(
  config: DiscordConfig,
  threadId: string,
  lastMessageId: string | null,
  match: LoadedMatch,
  stored: CursorRow | undefined,
  origin: string,
  report: ThreadSyncReport
) {
  const matchId = match.id
  // State kept for another match (the thread was re-linked) doesn't apply.
  const cursor = stored?.match_id === matchId ? stored : undefined

  // Skip Discord message fetches for idle threads whose last_message_id has not
  // moved, rechecking periodically to still catch in-place message edits.
  const checkedAt = cursor?.updated_at ? Date.parse(cursor.updated_at) : NaN
  const unchangedRecently =
    cursor != null &&
    lastMessageId != null &&
    cursor.last_message_id === lastMessageId &&
    Number.isFinite(checkedAt) &&
    Date.now() - checkedAt < UNCHANGED_EDIT_RECHECK_MS
  if (unchangedRecently) return

  // Saving compares against `current`, so a veto changed meanwhile is never overwritten.
  // Use the batch-loaded veto state from `loadMatchesById` when available to avoid N+1 DB reads.
  const [current, messages] = await Promise.all([
    match.vetoState !== undefined ? Promise.resolve(match.vetoState) : loadVetoImportState(matchId),
    listMessages(config, threadId),
  ])
  if (current == null) return // The match is gone.

  // A veto from before an opponent change (or the thread's opening) doesn't count.
  const veto = latestVeto(
    messagesSince(messages, cursor?.since_message_id ?? null),
    shorthandContext(match)
  )
  const next = veto?.lines ?? []
  const lastImported = cursor?.imported_lines ?? null
  const action = planVeto({
    current: current.lines,
    siteOwned: current.source === 'site',
    lastImported,
    pending: cursor?.pending_lines,
    dismissed: cursor?.dismissed_lines,
    next,
  })

  const base = {
    thread_id: threadId,
    match_id: matchId,
    last_message_id: lastMessageId,
    imported_lines: lastImported,
    dismissed_lines: cursor?.dismissed_lines ?? null,
  }

  if (action === 'save') {
    if (!(await updateImportedVeto(matchId, current, next))) return
    report.vetoes++
    await saveCursor({ ...base, ...NO_PROMPT, imported_lines: next })
    await sendMessage(config, threadId, vetoSavedMessage(next, matchUrl(origin, matchId)))
    return
  }

  if (action === 'prompt') {
    const hash = vetoHash(next)
    const body = vetoPromptMessage(next, veto?.authorId ?? null, hash)
    // Refresh the open prompt in place when there is one, so the thread
    // doesn't fill up with questions; post a new one if it was deleted.
    const edited = cursor?.pending_message_id
      ? await editMessage(config, threadId, cursor.pending_message_id, body)
      : null
    const messageId = edited?.id ?? (await sendMessage(config, threadId, body)).id
    report.prompts++
    await saveCursor({
      ...base,
      pending_lines: next,
      pending_hash: hash,
      pending_message_id: messageId,
      pending_author_id: veto?.authorId ?? null,
    })
    return
  }

  if (action === 'withdraw') {
    if (cursor?.pending_message_id) {
      await editMessage(
        config,
        threadId,
        cursor.pending_message_id,
        vetoPromptClosed('withdrawn', null)
      )
    }
    await saveCursor({ ...base, ...NO_PROMPT })
    return
  }

  // Nothing to do; keep the state current (a first sync of this thread, a re-link,
  // or a periodic edit-recheck so `updated_at` resets the cooldown window).
  const isPeriodicRecheck =
    cursor != null && lastMessageId != null && cursor.last_message_id === lastMessageId
  if (
    !stored ||
    stored.match_id !== matchId ||
    stored.last_message_id !== lastMessageId ||
    isPeriodicRecheck
  ) {
    await saveCursor({
      ...base,
      pending_lines: cursor?.pending_lines ?? null,
      pending_hash: cursor?.pending_hash ?? null,
      pending_message_id: cursor?.pending_message_id ?? null,
      pending_author_id: cursor?.pending_author_id ?? null,
    })
  }
}
