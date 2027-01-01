// The scrim finder in Discord: new requests are announced in #scrims, and each offer gets a
// private thread there for the two sides to talk, with Accept / Decline / Withdraw buttons
// (answered in discord-bot/interactions.ts). The thread follows the offer's status in the
// database, so a move made on the site or in Discord shows up the same way.
// Runs every minute from /api/discord/sync, and right after any scrim change (kickScrimSync).
import { env } from '#lib/server/env.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  addThreadMember,
  createPrivateThread,
  deleteMessage,
  DiscordApiError,
  discordConfig,
  editMessage,
  pinMessage,
  sendMessage,
  updateThread,
  type DiscordConfig,
} from '#lib/server/discord-events/api.ts'
import { siteOrigin } from '#lib/server/discord-events/sync.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { notifyScrimThread } from '#lib/server/notifications/events.ts'
import { isCaptainLike } from '#lib/server/teams/membership.ts'
import { scrimsEnabled } from '#lib/scrims/enabled.ts'
import { personalTeam, SCRIM_THREAD_WINDOW_MS } from '#lib/scrims/rules.ts'
import { leagueTeamsOf, ownerOf, profileIdsOf, type SideRow } from './sides'
import {
  offerPrompt,
  REMINDER_LEAD_MS,
  reminderNote,
  requestAnnouncement,
  stateNote,
  threadName,
  threadSide,
  threadState,
  type OfferThreadView,
  type SideInfo,
} from './thread-messages'

/** The text channel the bot posts in and opens private threads under. */
export const scrimsChannelId = () => env.DISCORD_SCRIMS_CHANNEL_ID?.trim() || null
/**
 * The layout of a thread's prompt: bump PROMPT_LAYOUT when its buttons or wording change, and
 * the sync rewrites every open thread's prompt. Setting or clearing the mod roles counts too.
 */
const PROMPT_LAYOUT = 2
export const promptVersion = () => PROMPT_LAYOUT * 2 + (scrimModRoleIds().length ? 1 : 0)

/** Roles "Call a mod" pings in a scrim thread: DISCORD_SCRIMS_MOD_ROLE_IDS, comma-separated. */
export const scrimModRoleIds = () =>
  (env.DISCORD_SCRIMS_MOD_ROLE_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{15,25}$/.test(id))
export const scrimThreadsEnabled = () =>
  Boolean(scrimsEnabled() && discordConfig() && scrimsChannelId())

export function scrimThreadUrl(threadId: string): string | null {
  const guildId = env.DISCORD_GUILD_ID?.trim()
  return guildId ? `https://discord.com/channels/${guildId}/${threadId}` : null
}

export type ScrimSyncReport = {
  configured: boolean
  announced: number
  unannounced: number
  opened: number
  updated: number
  reminded: number
  errors: string[]
}

/** Sync now rather than at the next minute, so the other side hears about it straight away. */
export function kickScrimSync(origin: string) {
  const config = discordConfig()
  if (config && scrimThreadsEnabled())
    inBackground('scrim sync', () => runScrimSync(config, origin))
}

/** A claim this old never finished (the run died); another run may take it over. */
const CLAIM_TIMEOUT_MS = 5 * 60_000

const OFFER_COLUMNS = `id, team_id, profile_id, status, proposed_at, block_count, note, discord_thread_id,
  discord_message_id, discord_status, thread_closed_at, discord_prompt_version,
  request:scrim_requests!scrim_offers_request_id_fkey (team_id, profile_id, status, map_count, maps)`

type OfferRow = SideRow & {
  id: string
  status: string
  proposed_at: string
  block_count: number | null
  note: string | null
  discord_thread_id: string | null
  discord_message_id: string | null
  discord_status: string | null
  thread_closed_at: string | null
  discord_prompt_version: number
  request: SideRow & { status: string; map_count: number; maps: string[] | null }
}

type RequestRow = SideRow & {
  id: string
  window_start: string
  window_end: string
  map_count: number
  maps: string[] | null
  note: string | null
}

/** Never throws: each failure lands in `errors` and the rest carries on. */
export async function runScrimSync(
  config: DiscordConfig,
  origin: string
): Promise<ScrimSyncReport> {
  const report: ScrimSyncReport = {
    configured: true,
    announced: 0,
    unannounced: 0,
    opened: 0,
    updated: 0,
    reminded: 0,
    errors: [],
  }
  const channelId = scrimsChannelId()
  // Off when the site flag is off, so the Discord side stops with the site.
  if (!channelId || !scrimsEnabled()) return { ...report, configured: false }
  const ctx = { config, channelId, url: `${siteOrigin(origin)}/scrims`, now: new Date(), report }
  const steps = [announceRequests, takeDownAnnouncements, openThreads, followOffers, remindBooked]
  for (const result of await Promise.allSettled(steps.map((step) => step(ctx))))
    if (result.status === 'rejected')
      report.errors.push(String(result.reason?.message ?? result.reason))
  return report
}

type Ctx = {
  config: DiscordConfig
  channelId: string
  url: string
  now: Date
  report: ScrimSyncReport
}

async function each<T extends { id: string }>(ctx: Ctx, rows: T[], fn: (row: T) => Promise<void>) {
  for (const row of rows) {
    try {
      await fn(row)
    } catch (err) {
      ctx.report.errors.push(`${row.id}: ${(err as Error).message}`)
    }
  }
}

function check<T>(
  { data, error }: { data: T | null; error: { message: string } | null },
  what: string
) {
  if (error) throw new Error(`Failed to ${what}: ${error.message}`)
  return data
}

/** New open requests get one post in #scrims, claimed first so two runs can't both post it. */
async function announceRequests(ctx: Ctx) {
  const stale = new Date(+ctx.now - CLAIM_TIMEOUT_MS).toISOString()
  const rows = (check(
    await supabaseAdmin
      .from('scrim_requests')
      .select('id, team_id, profile_id, window_start, window_end, map_count, maps, note')
      .is('discord_message_id', null)
      .or(`announced_at.is.null,announced_at.lt.${stale}`)
      .eq('status', 'open')
      .gt('window_end', ctx.now.toISOString())
      .limit(10),
    'load requests to announce'
  ) ?? []) as RequestRow[]
  if (!rows.length) return
  const info = await loadSideInfo(rows)
  await each(ctx, rows, async (row) => {
    const claimed = check(
      await supabaseAdmin
        .from('scrim_requests')
        .update({ announced_at: ctx.now.toISOString() })
        .eq('id', row.id)
        .is('discord_message_id', null)
        .or(`announced_at.is.null,announced_at.lt.${stale}`)
        .select('id'),
      'claim a request'
    )
    if (!claimed?.length) return
    let sent: { id: string } | null = null
    try {
      sent = await sendMessage(
        ctx.config,
        ctx.channelId,
        requestAnnouncement({
          side: info(row),
          windowStart: new Date(row.window_start),
          windowEnd: new Date(row.window_end),
          mapCount: row.map_count,
          maps: row.maps ?? [],
          note: row.note ?? '',
          url: ctx.url,
        })
      )
      check(
        await supabaseAdmin
          .from('scrim_requests')
          .update({ discord_message_id: sent.id })
          .eq('id', row.id)
          .select('id'),
        'save the announcement'
      )
    } catch (err) {
      // A post that went up but couldn't be saved is taken back, so the retry doesn't post it
      // twice. If the take-back fails the claim stays, and the request simply isn't re-posted.
      const takenBack = sent
        ? await deleteMessage(ctx.config, ctx.channelId, sent.id).then(
            () => true,
            () => false
          )
        : true
      if (takenBack)
        await supabaseAdmin
          .from('scrim_requests')
          .update({ announced_at: null })
          .eq('id', row.id)
          .is('discord_message_id', null)
      throw err
    }
    ctx.report.announced++
  })
}

/**
 * Rewrite a request's #scrims post after the poster edits it. Never throws. A request not yet
 * announced needs nothing: the next sync posts it with the new details.
 */
export async function refreshRequestAnnouncement(requestId: string, origin: string): Promise<void> {
  const config = discordConfig()
  const channelId = scrimsChannelId()
  if (!config || !channelId || !scrimThreadsEnabled()) return
  try {
    const { data: row, error } = await supabaseAdmin
      .from('scrim_requests')
      .select(
        'id, team_id, profile_id, window_start, window_end, map_count, maps, note, status, discord_message_id'
      )
      .eq('id', requestId)
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!row?.discord_message_id || row.status !== 'open') return
    const info = await loadSideInfo([row])
    await editMessage(
      config,
      channelId,
      row.discord_message_id,
      requestAnnouncement({
        side: info(row),
        windowStart: new Date(row.window_start),
        windowEnd: new Date(row.window_end),
        mapCount: row.map_count,
        maps: row.maps ?? [],
        note: row.note ?? '',
        url: `${siteOrigin(origin)}/scrims`,
      })
    )
  } catch (err) {
    console.warn('Scrim announcement edit failed:', (err as Error).message)
  }
}

/** A request that's booked, withdrawn or past its window comes off #scrims. */
async function takeDownAnnouncements(ctx: Ctx) {
  const rows = (check(
    await supabaseAdmin
      .from('scrim_requests')
      .select('id, discord_message_id')
      .not('discord_message_id', 'is', null)
      .or(`status.neq.open,window_end.lte.${ctx.now.toISOString()}`)
      .limit(25),
    'load announcements to take down'
  ) ?? []) as Array<{ id: string; discord_message_id: string }>
  await each(ctx, rows, async (row) => {
    await deleteMessage(ctx.config, ctx.channelId, row.discord_message_id)
    check(
      await supabaseAdmin
        .from('scrim_requests')
        .update({ discord_message_id: null })
        .eq('id', row.id)
        .eq('discord_message_id', row.discord_message_id)
        .select('id'),
      'clear the announcement'
    )
    ctx.report.unannounced++
  })
}

/** Pin a thread's prompt so its buttons stay one click away; a missing permission isn't worth failing over. */
async function pinPrompt(
  config: DiscordConfig,
  threadId: string,
  messageId: string
): Promise<void> {
  await pinMessage(config, threadId, messageId).catch((err) =>
    console.warn(`[scrims] could not pin the prompt in thread ${threadId}:`, err)
  )
}

/**
 * Add and notify whoever belongs in an offer's thread: who speaks for each side while it is
 * pending, both whole teams once it is booked. Never throws.
 */
async function bringIn(ctx: Ctx, threadId: string, v: OfferThreadView) {
  const [offerer, requester] = [threadSide(v.offerer, v.state), threadSide(v.requester, v.state)]
  await notifyScrimThread({
    offerId: v.offerId,
    booked: v.state === 'accepted',
    proposedAt: v.proposedAt,
    offerer: { name: offerer.name, profileIds: offerer.profileIds ?? [] },
    requester: { name: requester.name, profileIds: requester.profileIds ?? [] },
  })
  // Someone who can't see #scrims can't be added; the prompt still names their side.
  await Promise.allSettled(
    [...new Set([...offerer.discordIds, ...requester.discordIds])].map((id) =>
      addThreadMember(ctx.config, threadId, id)
    )
  )
}

/** A live offer without a thread gets one, with its people added and the prompt posted. */
async function openThreads(ctx: Ctx) {
  const stale = new Date(+ctx.now - CLAIM_TIMEOUT_MS).toISOString()
  const unclaimed = `thread_claimed_at.is.null,thread_claimed_at.lt.${stale}`
  const rows = (check(
    await supabaseAdmin
      .from('scrim_offers')
      .select(OFFER_COLUMNS)
      .is('discord_thread_id', null)
      .in('status', ['pending', 'accepted'])
      .gt('proposed_at', new Date(+ctx.now - SCRIM_THREAD_WINDOW_MS).toISOString())
      .or(unclaimed)
      .limit(10),
    'load offers without a thread'
  ) ?? []) as unknown as OfferRow[]
  const live = rows
    .map(normalize)
    // A pending offer gets a thread only while its request is open; an accepted one is booked.
    .filter(
      (r) =>
        (r.status === 'accepted' || r.request.status === 'open') &&
        threadState(r.status, new Date(r.proposed_at), ctx.now).open
    )
  if (!live.length) return
  const info = await loadSideInfo(live.flatMap((r) => [r, r.request]))
  await each(ctx, live, async (row) => {
    const claimed = check(
      await supabaseAdmin
        .from('scrim_offers')
        .update({ thread_claimed_at: ctx.now.toISOString() })
        .eq('id', row.id)
        .is('discord_thread_id', null)
        .or(unclaimed)
        .select('id'),
      'claim an offer'
    )
    if (!claimed?.length) return
    const v = view(ctx, row, info)
    let threadId: string | undefined
    let saved = false
    try {
      const thread = await createPrivateThread(ctx.config, ctx.channelId, threadName(v))
      threadId = thread.id
      // Saved straight away: if anything after this fails, the next run follows this thread
      // instead of opening another one. A missing prompt is posted by followOffers.
      check(
        await supabaseAdmin
          .from('scrim_offers')
          .update({ discord_thread_id: thread.id, discord_status: v.state })
          .eq('id', row.id)
          .select('id'),
        'save the thread'
      )
      saved = true
      // Once per thread, and even if the Discord prompt below fails.
      await bringIn(ctx, thread.id, v)
      const prompt = await sendMessage(ctx.config, thread.id, offerPrompt(v))
      await pinPrompt(ctx.config, thread.id, prompt.id)
      check(
        await supabaseAdmin
          .from('scrim_offers')
          .update({ discord_message_id: prompt.id, discord_prompt_version: promptVersion() })
          .eq('id', row.id)
          .select('id'),
        'save the prompt'
      )
    } catch (err) {
      if (!saved) {
        // Nothing saved: archive any thread made, and let the next run try again.
        if (threadId)
          await updateThread(ctx.config, threadId, { archived: true, locked: true }).catch(
            () => undefined
          )
        await supabaseAdmin
          .from('scrim_offers')
          .update({ thread_claimed_at: null })
          .eq('id', row.id)
      }
      throw err
    }
    ctx.report.opened++
  })
}

/**
 * Bring each open thread in line with its offer: a note for every status change, the prompt's
 * buttons updated, and the thread closed (archived and locked) once the offer is over.
 * An offer put back to pending on the site reopens its thread.
 */
async function followOffers(ctx: Ctx) {
  const rows = (check(
    await supabaseAdmin
      .from('scrim_offers')
      .select(OFFER_COLUMNS)
      .not('discord_thread_id', 'is', null)
      .or(`thread_closed_at.is.null,and(status.eq.pending,proposed_at.gt.${ctx.now.toISOString()})`)
      .neq('discord_status', 'gone')
      .limit(50),
    'load open scrim threads'
  ) ?? []) as unknown as OfferRow[]
  const due = rows.map(normalize).filter((r) => {
    const { state, open } = threadState(r.status, new Date(r.proposed_at), ctx.now)
    return (
      state !== r.discord_status ||
      open !== !r.thread_closed_at ||
      (open && !r.discord_message_id) ||
      // An open thread whose buttons are out of date.
      (open && r.discord_prompt_version !== promptVersion())
    )
  })
  if (!due.length) return
  const info = await loadSideInfo(due.flatMap((r) => [r, r.request]))
  await each(ctx, due, async (row) => {
    const { open } = threadState(row.status, new Date(row.proposed_at), ctx.now)
    const v = view(ctx, row, info)
    const threadId = row.discord_thread_id!
    const before = {
      discord_status: row.discord_status,
      thread_closed_at: row.thread_closed_at,
      discord_prompt_version: row.discord_prompt_version,
    }
    let claim = supabaseAdmin
      .from('scrim_offers')
      .update({
        discord_status: v.state,
        thread_closed_at: open ? null : ctx.now.toISOString(),
        discord_prompt_version: promptVersion(),
      })
      .eq('id', row.id)
      .eq('discord_prompt_version', row.discord_prompt_version)
    claim = row.discord_status
      ? claim.eq('discord_status', row.discord_status)
      : claim.is('discord_status', null)
    claim = row.thread_closed_at
      ? claim.eq('thread_closed_at', row.thread_closed_at)
      : claim.is('thread_closed_at', null)
    const claimed = check(await claim.select('id'), 'claim a thread update')
    if (!claimed?.length) return
    // Booked this close to the start, the booking note is the reminder. Best effort: at worst
    // both are posted.
    if (v.state === 'accepted' && +v.proposedAt - +ctx.now <= REMINDER_LEAD_MS)
      await supabaseAdmin
        .from('scrim_offers')
        .update({ reminded_at: ctx.now.toISOString() })
        .eq('id', row.id)
        .is('reminded_at', null)
    let noteSent = false
    try {
      if (open && row.thread_closed_at)
        await updateThread(ctx.config, threadId, { archived: false, locked: false })
      if (v.state !== row.discord_status) {
        await sendMessage(ctx.config, threadId, stateNote(v))
        noteSent = true
        // Booked: the rest of both teams join. After the note, so a retry can't notify them twice.
        if (v.state === 'accepted') await bringIn(ctx, threadId, v)
      }
      let promptId = row.discord_message_id
      if (promptId) {
        try {
          await editMessage(ctx.config, threadId, promptId, offerPrompt(v))
        } catch (err) {
          // The prompt was deleted by hand: post a new one.
          if (!(err instanceof DiscordApiError && err.status === 404)) throw err
          promptId = null
        }
      }
      if (!promptId) {
        const prompt = await sendMessage(ctx.config, threadId, offerPrompt(v))
        await pinPrompt(ctx.config, threadId, prompt.id)
        check(
          await supabaseAdmin
            .from('scrim_offers')
            .update({ discord_message_id: prompt.id })
            .eq('id', row.id)
            .select('id'),
          'save the prompt'
        )
      }
      if (!open) await updateThread(ctx.config, threadId, { archived: true, locked: true })
    } catch (err) {
      if (err instanceof DiscordApiError && err.status === 404) {
        // The thread itself was deleted by hand. Nothing is left to follow, so stop (`gone` is never picked up again).
        await supabaseAdmin
          .from('scrim_offers')
          .update({ discord_status: 'gone', thread_closed_at: ctx.now.toISOString() })
          .eq('id', row.id)
        return
      }
      // A state note that already went out stays recorded, so a retry can't post it again.
      await supabaseAdmin
        .from('scrim_offers')
        .update(
          noteSent
            ? {
                thread_closed_at: before.thread_closed_at,
                discord_prompt_version: before.discord_prompt_version,
              }
            : before
        )
        .eq('id', row.id)
      throw err
    }
    ctx.report.updated++
  })
}

/** Ping both sides in a booked scrim's thread once, an hour before it starts. */
async function remindBooked(ctx: Ctx) {
  const rows = (check(
    await supabaseAdmin
      .from('scrim_offers')
      .select(OFFER_COLUMNS)
      .eq('status', 'accepted')
      // Set once followOffers has picked up the booking, so the reminder never comes first.
      .eq('discord_status', 'accepted')
      .is('reminded_at', null)
      .is('thread_closed_at', null)
      .not('discord_thread_id', 'is', null)
      .gt('proposed_at', ctx.now.toISOString())
      .lte('proposed_at', new Date(+ctx.now + REMINDER_LEAD_MS).toISOString())
      .limit(25),
    'load scrims to remind'
  ) ?? []) as unknown as OfferRow[]
  if (!rows.length) return
  const due = rows.map(normalize)
  const info = await loadSideInfo(due.flatMap((r) => [r, r.request]))
  await each(ctx, due, async (row) => {
    const claimed = check(
      await supabaseAdmin
        .from('scrim_offers')
        .update({ reminded_at: ctx.now.toISOString() })
        .eq('id', row.id)
        .eq('status', 'accepted')
        .is('reminded_at', null)
        .select('id'),
      'claim a reminder'
    )
    if (!claimed?.length) return
    try {
      await sendMessage(ctx.config, row.discord_thread_id!, reminderNote(view(ctx, row, info)))
    } catch (err) {
      // A deleted thread has nobody to remind. Anything else is tried again next minute.
      if (err instanceof DiscordApiError && err.status === 404) return
      await supabaseAdmin.from('scrim_offers').update({ reminded_at: null }).eq('id', row.id)
      throw err
    }
    ctx.report.reminded++
  })
}

/** PostgREST returns a to-one embed as an object, but older clients typed it as an array. */
const normalize = (row: OfferRow): OfferRow => ({
  ...row,
  request: Array.isArray(row.request) ? row.request[0] : row.request,
})

function view(ctx: Ctx, row: OfferRow, info: SideLookup): OfferThreadView {
  const proposedAt = new Date(row.proposed_at)
  return {
    offerId: row.id,
    state: threadState(row.status, proposedAt, ctx.now).state,
    proposedAt,
    blockCount: row.block_count ?? undefined,
    note: row.note ?? '',
    mapCount: row.request.map_count,
    maps: row.request.maps ?? [],
    requester: info(row.request),
    offerer: info(row, row.request),
    url: ctx.url,
    modHelp: scrimModRoleIds().length > 0,
  }
}

/** A row's side. Given its opponent, a player on that same team keeps their own pickup name. */
type SideLookup = (row: SideRow, opponent?: SideRow) => SideInfo

/**
 * Names and Discord accounts for every side among `rows`: a team speaks through its captains, and
 * a row a player made through that player alone, under their league team's name once they have
 * one. Only a team's own rows carry its role, so a reminder on a player's scrim pings just them;
 * `team` is everyone, brought in and notified once the scrim is booked.
 */
async function loadSideInfo(rows: SideRow[]): Promise<SideLookup> {
  const captained = [...new Set(rows.flatMap((r) => (r.team_id ? [r.team_id] : [])))]
  const profileIds = profileIdsOf(rows)
  const leagues = await leagueTeamsOf(profileIds)
  const teamIds = [...new Set([...captained, ...leagues.values()])]
  const none = { data: [], error: null }
  const [teams, members, players] = await Promise.all([
    teamIds.length
      ? supabaseAdmin.from('teams').select('id, name, discord_role_id').in('id', teamIds)
      : none,
    teamIds.length
      ? supabaseAdmin
          .from('team_memberships')
          .select('team_id, profile_id, role, profiles (discord_id)')
          .in('team_id', teamIds)
          .eq('is_active', true)
          .is('left_at', null)
      : none,
    profileIds.length
      ? supabaseAdmin.from('profiles').select('id, display_name, discord_id').in('id', profileIds)
      : none,
  ])
  const sides = new Map<string, SideInfo>()
  for (const t of check(teams, 'load scrim teams') ?? [])
    sides.set(t.id, { name: t.name, discordIds: [], profileIds: [], roleId: t.discord_role_id })
  const rosters = new Map<string, { discordIds: Set<string>; profileIds: Set<string> }>()
  for (const m of (check(members, 'load team rosters') ?? []) as Array<{
    team_id: string
    profile_id: string | null
    role: string | null
    profiles: { discord_id: string | null } | Array<{ discord_id: string | null }> | null
  }>) {
    const discordId = (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles)?.discord_id
    const roster = rosters.get(m.team_id) ?? { discordIds: new Set(), profileIds: new Set() }
    rosters.set(m.team_id, roster)
    if (m.profile_id) roster.profileIds.add(m.profile_id)
    if (discordId) roster.discordIds.add(discordId)
    const side = sides.get(m.team_id)
    if (!side || !isCaptainLike(m.role)) continue
    if (m.profile_id) side.profileIds?.push(m.profile_id)
    if (discordId && !side.discordIds.includes(discordId)) side.discordIds.push(discordId)
  }
  for (const p of check(players, 'load scrim players') ?? [])
    sides.set(p.id, {
      name: personalTeam(p).name,
      discordIds: p.discord_id ? [p.discord_id] : [],
      profileIds: [p.id],
    })
  return (row, opponent) => {
    const owner = ownerOf(row, leagues)
    const stored = sides.get((row.team_id ?? row.profile_id)!)
    const teammates = !!opponent && ownerOf(opponent, leagues) === owner
    // Two sides from one team stay two people; pinging the whole team for both says nothing.
    const isTeam = !teammates && (!!row.team_id || leagues.has(row.profile_id!))
    const roster = rosters.get(owner)
    return {
      name: (teammates ? stored : sides.get(owner))?.name ?? 'Unknown team',
      discordIds: stored?.discordIds ?? [],
      roleId: stored?.roleId ?? null,
      profileIds: stored?.profileIds,
      team: isTeam
        ? {
            discordIds: [...(roster?.discordIds ?? [])],
            profileIds: [...(roster?.profileIds ?? [])],
            roleId: sides.get(owner)?.roleId ?? null,
          }
        : undefined,
    }
  }
}
