import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { loadActiveSeasonTeams, siteOrigin } from '#lib/server/discord-events/sync.ts'
import { matchUrl, parseMatchTitle } from '#lib/server/discord-events/plan.ts'
import {
  CANCEL_MATCH,
  CREATE_MATCH,
  LINK_MATCH,
  MATCH_DMS,
  POSTPONE,
  SET_TIME,
  STREAM,
} from './commands'
import { setMatchDmOptIn } from '#lib/server/discord/match-dms.ts'
import { cancelMatchProblem, matchCancelledMessage } from './cancel'
import { editOriginalResponse } from '#lib/server/discord-events/api.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { profileForDiscordUser } from '#lib/server/discord-events/sync.ts'
import {
  eveningTimeChoices,
  parseClock,
  parseDay,
  parseMatchTime,
  parseZone,
  upcomingDayChoices,
} from './central-time'
import {
  loadSettableMatch,
  matchAccessProblem,
  matchForThread,
  postponeProblem,
  setMatchTime,
  setTimeConfirmation,
  setTimeProblem,
} from './set-time'
import { loadVetoImportState, updateImportedVeto } from '#lib/server/matches/veto.ts'
import { isHttpError } from '@sveltejs/kit'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { scrimsEnabled } from '#lib/scrims/enabled.ts'
import { kickScrimSync, scrimModRoleIds } from '#lib/server/scrims/discord.ts'
import { makeMove, type Move } from '#lib/server/scrims/moves.ts'
import { sideForProfile } from '#lib/server/scrims/sides.ts'
import { requestIdOfOffer } from '#lib/server/scrims/store.ts'
import { parseScrimButtonId, type ScrimButton } from '#lib/server/scrims/thread-messages.ts'
import {
  linkThreadToMatch,
  loadCursor,
  loadOpenMatches,
  NO_PROMPT,
  saveCursor,
  schedulingForumId,
} from './thread-sync'
import {
  canAnswerVetoPrompt,
  canSetMatchTime,
  filterMatchChoices,
  matchChoiceLabel,
  parseTimeButtonId,
  parseVetoButtonId,
  canReplaceVeto,
  timeProposalClosed,
  timeProposalMessage,
  vetoPromptClosed,
  type ThreadMatch,
} from './threads'
import {
  matchCreatedMessage,
  matchPostponedMessage,
  parseReviewButtonId,
  parseStreamLink,
  pickMatchTeams,
  reviewClosedMessage,
  streamSetMessage,
  timeSetForReviewMessage,
  vetoUrl,
  type CreatorTeam,
} from './review'
import {
  cancelThreadMatch,
  createThreadMatch,
  flagTimeForReview,
  loadCancellableMatch,
  loadReview,
  loadRosteredTeams,
  loadSeasonTeam,
  loadThreadMatchState,
  removeThreadMatch,
  setThreadStream,
  settleReview,
} from './thread-match'

/**
 * Answers to the interactions Discord POSTs to /api/discord/interactions.
 * https://discord.com/developers/docs/interactions/receiving-and-responding
 */

export const InteractionType = { Ping: 1, Command: 2, Component: 3, Autocomplete: 4 } as const

const Response = {
  Pong: 1,
  Message: 4,
  DeferredMessage: 5,
  DeferredUpdate: 6,
  UpdateMessage: 7,
  AutocompleteResult: 8,
} as const

/** Only the person who ran the command sees the reply. */
const EPHEMERAL = 1 << 6

/** Discord's channel types for public and private threads. */
const THREAD_TYPES = new Set([11, 12])

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Option = { name: string; type: number; value?: unknown; focused?: boolean }

export type Interaction = {
  type: number
  /** For editing a deferred reply. */
  application_id?: string
  token?: string
  data?: { name?: string; options?: Option[]; custom_id?: string }
  channel_id?: string
  /** Who clicked or typed, with their permissions in this channel. */
  member?: { user?: { id?: string }; permissions?: string }
  channel?: { id: string; type: number; name?: string; parent_id?: string | null }
}

export type InteractionResponse = { type: number; data?: Record<string, unknown> }

function reply(content: string, ephemeral = false): InteractionResponse {
  return {
    type: Response.Message,
    data: { content, flags: ephemeral ? EPHEMERAL : 0, allowed_mentions: { parse: [] } },
  }
}

/**
 * Why `/link-match` can't run in this channel, or null if it can: it has to
 * be a thread, and a thread of the scheduling forum when one is configured.
 */
export function linkMatchChannelProblem(
  channel: Interaction['channel'],
  forumId: string | null,
  command = 'link-match'
): string | null {
  if (!channel || !THREAD_TYPES.has(channel.type)) {
    return `Run \`/${command}\` inside the match’s scheduling thread.`
  }
  if (forumId && channel.parent_id !== forumId) {
    return `Run \`/${command}\` inside a thread in the match scheduling forum.`
  }
  return null
}

/**
 * The active season's teams, cached briefly: autocomplete asks on every
 * keystroke, and each answer has to reach Discord within 3 seconds.
 */
const teamsCache = new TtlCache<Awaited<ReturnType<typeof loadActiveSeasonTeams>>>({
  ttlMs: 30_000,
  maxEntries: 1,
})
function activeSeasonTeams() {
  return teamsCache.wrap('teams', loadActiveSeasonTeams)
}

/** Put matches the thread's title names first, so the right one is at the top. */
async function orderForThread(matches: ThreadMatch[], threadName: string | undefined) {
  if (!threadName) return matches
  const pair = parseMatchTitle(threadName, await activeSeasonTeams())
  if (!pair) return matches
  const ids = new Set([pair[0].id, pair[1].id])
  const named = (m: ThreadMatch) =>
    Boolean(m.team_a && m.team_b && ids.has(m.team_a.id) && ids.has(m.team_b.id))
  return [...matches.filter(named), ...matches.filter((m) => !named(m))]
}

async function autocompleteLinkMatch(interaction: Interaction): Promise<InteractionResponse> {
  const focused = interaction.data?.options?.find((o) => o.focused)
  const query = typeof focused?.value === 'string' ? focused.value : ''
  // Warm the team list alongside the match list instead of after it.
  const [open] = await Promise.all([loadOpenMatches(), activeSeasonTeams()])
  const matches = await orderForThread(open, interaction.channel?.name)
  const choices = filterMatchChoices(matches, query)
    .slice(0, 25)
    .map((m) => ({ name: matchChoiceLabel(m), value: m.id }))
  return { type: Response.AutocompleteResult, data: { choices } }
}

function optionValue(interaction: Interaction, name: string): string {
  const value = interaction.data?.options?.find((o) => o.name === name)?.value
  return typeof value === 'string' ? value.trim() : ''
}

/** Day and time pickers for /set-time; anything typed that reads as a day or time is offered first. */
function autocompleteSetTime(interaction: Interaction): InteractionResponse {
  const focused = interaction.data?.options?.find((o) => o.focused)
  const typed = typeof focused?.value === 'string' ? focused.value.trim() : ''
  const lower = typed.toLowerCase()
  const now = new Date()
  // Discord sends the options filled in so far, so a timezone picked first labels the list.
  const zone = parseZone(optionValue(interaction, 'timezone')) ?? undefined
  const list = focused?.name === 'time' ? eveningTimeChoices(zone) : upcomingDayChoices(now, zone)
  const readable =
    typed && (focused?.name === 'time' ? parseClock(typed) : parseDay(typed, now, zone))
  const choices = [
    ...(readable ? [{ name: typed.slice(0, 100), value: typed.slice(0, 100) }] : []),
    ...list.filter((c) => !lower || c.name.toLowerCase().includes(lower)),
  ].slice(0, 25)
  return { type: Response.AutocompleteResult, data: { choices } }
}

/** The active-season teams the person who ran this is on; not looked up for staff, who don't need one. */
async function callerTeamIds(interaction: Interaction): Promise<string[]> {
  if (canSetMatchTime(interaction.member)) return []
  const profileId = await profileForDiscordUser(interaction.member?.user?.id)
  return (await loadRosteredTeams(profileId)).map((t) => t.id)
}

/**
 * Checks that are quick (where, who, what was typed) answer at once and privately.
 * Staff set the time straight away: the save runs after a deferred reply,
 * since it also updates the Discord event and the schedule post, then fills
 * the reply in. A time from a player on either team is saved the same way, and
 * the reply carries Approve and Reject buttons for staff (see `answerReview`).
 */
async function runSetTime(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const threadId = interaction.channel_id ?? interaction.channel?.id
  if (!threadId || !interaction.channel || ![11, 12].includes(interaction.channel.type)) {
    return reply('Run `/set-time` inside the match’s scheduling thread.', true)
  }
  const matchId = await matchForThread(threadId)
  if (!matchId) {
    return reply('This thread has no match yet. Create it with `/create-match` first.', true)
  }
  const isStaff = canSetMatchTime(interaction.member)
  const [match, ownTeamIds] = await Promise.all([
    loadSettableMatch(matchId),
    callerTeamIds(interaction),
  ])
  const problem = setTimeProblem(match) ?? matchAccessProblem(match!, isStaff, ownTeamIds)
  if (problem) return reply(problem, true)

  const parsed = parseMatchTime(
    optionValue(interaction, 'date'),
    optionValue(interaction, 'time'),
    new Date(),
    parseZone(optionValue(interaction, 'timezone'))
  )
  if (!parsed.ok) return reply(parsed.error, true)

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)

  // Staff set it outright. A player's time takes effect too, so a last-minute
  // match isn't held up, and staff get buttons to keep it or undo it.
  const userId = interaction.member?.user?.id ?? null
  const previous = match!.scheduled_at
  const previousUnix = previous ? Math.floor(new Date(previous).getTime() / 1000) : null
  if (previousUnix === parsed.unix) {
    return reply(`**${match!.pairing}** is already set for <t:${parsed.unix}:F>.`, true)
  }
  inBackground('set match time', async () => {
    let body: Record<string, unknown>
    try {
      await setMatchTime({
        matchId,
        scheduledAt: parsed.iso,
        actorProfileId: await profileForDiscordUser(userId),
        origin: siteOrigin(requestOrigin),
      })
      if (isStaff) {
        await settleReview(matchId, 'time', null)
        body = {
          content: setTimeConfirmation(match!.pairing, parsed.unix, Boolean(previous)),
          allowed_mentions: { parse: [] },
        }
      } else {
        await flagTimeForReview(matchId, { by: userId, from: previous, to: parsed.iso })
        body = timeSetForReviewMessage({
          pairing: match!.pairing,
          matchId,
          unix: parsed.unix,
          previousUnix,
          setterId: userId,
        })
      }
    } catch (err) {
      console.error('set-time failed:', err)
      body = {
        content: 'Something went wrong saving the time. Try again in a minute.',
        allowed_mentions: { parse: [] },
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredMessage }
}

/** Option values as typed: the focused one, for autocomplete. */
function focusedOption(interaction: Interaction): { name: string; typed: string } {
  const focused = interaction.data?.options?.find((o) => o.focused)
  return {
    name: focused?.name ?? '',
    typed: typeof focused?.value === 'string' ? focused.value.trim() : '',
  }
}

/** Ignoring case, spaces and punctuation, as the title linker does. */
function loose(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** A team option: the id the picker sends, or a name or tag typed in full. */
async function resolveTeamOption(value: string): Promise<CreatorTeam | null> {
  if (!value) return null
  if (UUID_RE.test(value)) return loadSeasonTeam(value)
  const wanted = loose(value)
  const teams = await activeSeasonTeams()
  const found = teams.find((t) => loose(t.name) === wanted || (t.tag && loose(t.tag) === wanted))
  return found ? { id: found.id, name: found.name } : null
}

async function autocompleteCreateMatch(interaction: Interaction): Promise<InteractionResponse> {
  const { name } = focusedOption(interaction)
  if (name === 'date' || name === 'time') return autocompleteSetTime(interaction)
  const { typed } = focusedOption(interaction)
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean)
  const teams = await activeSeasonTeams()
  const choices = teams
    .filter((t) => {
      const text = `${t.name} ${t.tag ?? ''}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 25)
    .map((t) => ({
      name: (t.tag ? `${t.name} (${t.tag})` : t.name).slice(0, 100),
      value: t.id,
    }))
  return { type: Response.AutocompleteResult, data: { choices } }
}

/**
 * `/create-match` in a thread: the match goes on the site at once, linked to
 * the thread, with its veto link and (if given) its time. A player creates it
 * for their own team, and staff get buttons to approve or remove it.
 */
async function runCreateMatch(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const problem = linkMatchChannelProblem(interaction.channel, schedulingForumId(), 'create-match')
  if (problem) return reply(problem, true)
  const threadId = interaction.channel!.id
  const origin = siteOrigin(requestOrigin)

  const teamValue = optionValue(interaction, 'team')
  const userId = interaction.member?.user?.id ?? null
  // Independent lookups, side by side: Discord wants an answer within 3 seconds,
  // so the reply waits on two rounds of queries, not one after another.
  const [linkedId, opponent, team, profileId] = await Promise.all([
    matchForThread(threadId),
    resolveTeamOption(optionValue(interaction, 'opponent')),
    teamValue ? resolveTeamOption(teamValue) : Promise.resolve(null),
    profileForDiscordUser(userId),
  ])
  const [linked, ownTeams] = await Promise.all([
    linkedId ? loadThreadMatchState(linkedId) : Promise.resolve(null),
    loadRosteredTeams(profileId),
  ])
  if (linked && (linked.status === 'scheduled' || linked.status === 'live')) {
    return reply(
      `This thread is already for **${linked.pairing}**: ${matchUrl(origin, linked.id)}\n` +
        'Use `/set-time` to change its time. Staff can point the thread elsewhere with `/link-match`.',
      true
    )
  }
  if (!opponent) return reply('Pick the opponent from the list as you type.', true)
  if (teamValue && !team) return reply('Pick your team from the list as you type.', true)

  const bestOfRaw = interaction.data?.options?.find((o) => o.name === 'best-of')?.value
  const bestOf: 3 | 5 = bestOfRaw === 5 ? 5 : 3
  const outOfGroup =
    interaction.data?.options?.find((o) => o.name === 'out-of-group')?.value === true

  const date = optionValue(interaction, 'date')
  const time = optionValue(interaction, 'time')
  let scheduled: { iso: string; unix: number } | null = null
  if (date || time) {
    if (!date || !time) return reply('Give both `date` and `time`, or neither.', true)
    const parsed = parseMatchTime(
      date,
      time,
      new Date(),
      parseZone(optionValue(interaction, 'timezone'))
    )
    if (!parsed.ok) return reply(parsed.error, true)
    scheduled = { iso: parsed.iso, unix: parsed.unix }
  }

  const isStaff = canSetMatchTime(interaction.member)
  const picked = pickMatchTeams({
    isStaff,
    ownTeams,
    team,
    opponent,
  })
  if (!picked.ok) return reply(picked.error, true)

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)

  inBackground('create match', async () => {
    let body: unknown
    try {
      const matchId = await createThreadMatch({
        threadId,
        teamA: picked.teamA,
        teamB: picked.teamB,
        bestOf,
        outOfGroup,
        scheduledAt: scheduled?.iso ?? null,
        creatorDiscordId: userId,
        creatorProfileId: profileId,
        needsReview: !isStaff,
        origin,
      })
      body = matchCreatedMessage({
        pairing: `${picked.teamA.name} vs ${picked.teamB.name}`,
        bestOf,
        outOfGroup,
        matchId,
        matchUrl: matchUrl(origin, matchId),
        vetoUrl: vetoUrl(origin, matchId),
        unix: scheduled?.unix ?? null,
        creatorId: userId,
        needsReview: !isStaff,
      })
    } catch (err) {
      console.error('create-match failed:', err)
      body = {
        content: 'Something went wrong creating the match. Try again in a minute.',
        allowed_mentions: { parse: [] },
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredMessage }
}

/** `/stream` in a linked thread: the link becomes the match's primary stream. */
async function runStream(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const problem = linkMatchChannelProblem(interaction.channel, schedulingForumId(), 'stream')
  if (problem) return reply(problem, true)
  const matchId = await matchForThread(interaction.channel!.id)
  if (!matchId) {
    return reply('This thread has no match yet. Create it with `/create-match` first.', true)
  }
  const [match, ownTeamIds] = await Promise.all([
    loadSettableMatch(matchId),
    callerTeamIds(interaction),
  ])
  const matchProblem =
    setTimeProblem(match) ??
    matchAccessProblem(match!, canSetMatchTime(interaction.member), ownTeamIds)
  if (matchProblem) return reply(matchProblem, true)
  const link = parseStreamLink(optionValue(interaction, 'link'))
  if (!link) {
    return reply(
      'That isn’t a Twitch, YouTube or Kick link, e.g. `https://twitch.tv/yourchannel`.',
      true
    )
  }

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)
  const userId = interaction.member?.user?.id ?? null
  inBackground('set stream', async () => {
    let body: unknown
    try {
      await setThreadStream(matchId, link, siteOrigin(requestOrigin))
      body = streamSetMessage(match!.pairing, link, userId)
    } catch (err) {
      console.error('stream failed:', err)
      body = {
        content: 'Something went wrong saving the stream. Try again in a minute.',
        allowed_mentions: { parse: [] },
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredMessage }
}

/**
 * `/cancel-match` in a linked thread. Staff cancel any unplayed match; a
 * player only an out-of-group match their team is in. See ./cancel.ts.
 */
async function runCancelMatch(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const problem = linkMatchChannelProblem(interaction.channel, schedulingForumId(), 'cancel-match')
  if (problem) return reply(problem, true)
  const matchId = await matchForThread(interaction.channel!.id)
  if (!matchId) return reply('This thread has no match to cancel.', true)

  const userId = interaction.member?.user?.id ?? null
  const isStaff = canSetMatchTime(interaction.member)
  const [match, profileId] = await Promise.all([
    loadCancellableMatch(matchId),
    profileForDiscordUser(userId),
  ])
  const ownTeams = isStaff ? [] : await loadRosteredTeams(profileId)
  const refusal = cancelMatchProblem({
    match,
    isStaff,
    ownTeamIds: ownTeams.map((t) => t.id),
  })
  if (refusal) return reply(refusal, true)

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)
  const origin = siteOrigin(requestOrigin)
  const reason = optionValue(interaction, 'reason').slice(0, 200)
  inBackground('cancel match', async () => {
    let body: unknown
    try {
      await cancelThreadMatch({ matchId, actorProfileId: profileId, reason, origin })
      body = matchCancelledMessage({
        pairing: match!.pairing,
        cancellerId: userId,
        reason,
        matchUrl: matchUrl(origin, matchId),
      })
    } catch (err) {
      console.error('cancel-match failed:', err)
      body = {
        content: 'Something went wrong cancelling the match. Try again in a minute.',
        allowed_mentions: { parse: [] },
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredMessage }
}

/**
 * `/postpone` in a linked thread: the match keeps its place but loses its
 * time, so its Discord event comes down until `/set-time` gives it a new one.
 * Staff postpone outright; a player's postponement takes effect too and is
 * flagged for staff, who can restore the old time.
 */
async function runPostpone(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const problem = linkMatchChannelProblem(interaction.channel, schedulingForumId(), 'postpone')
  if (problem) return reply(problem, true)
  const matchId = await matchForThread(interaction.channel!.id)
  if (!matchId) return reply('This thread has no match to postpone.', true)
  const isStaff = canSetMatchTime(interaction.member)
  const [match, ownTeamIds] = await Promise.all([
    loadSettableMatch(matchId),
    callerTeamIds(interaction),
  ])
  // Who before what: an outsider isn't told to set a time they can't set.
  const refusal =
    setTimeProblem(match) ??
    matchAccessProblem(match!, isStaff, ownTeamIds) ??
    postponeProblem(match)
  if (refusal) return reply(refusal, true)

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)
  const userId = interaction.member?.user?.id ?? null
  const previous = match!.scheduled_at!
  const reason = optionValue(interaction, 'reason').slice(0, 200)
  inBackground('postpone match', async () => {
    let body: unknown
    try {
      await setMatchTime({
        matchId,
        scheduledAt: null,
        actorProfileId: await profileForDiscordUser(userId),
        origin: siteOrigin(requestOrigin),
      })
      if (isStaff) await settleReview(matchId, 'time', null)
      else await flagTimeForReview(matchId, { by: userId, from: previous, to: null })
      body = matchPostponedMessage({
        pairing: match!.pairing,
        matchId,
        previousUnix: Math.floor(new Date(previous).getTime() / 1000),
        postponerId: userId,
        reason,
        review: !isStaff,
      })
    } catch (err) {
      console.error('postpone failed:', err)
      body = {
        content: 'Something went wrong postponing the match. Try again in a minute.',
        allowed_mentions: { parse: [] },
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredMessage }
}

/** Whether `iso` is the time a review button names; a unix of 0 means no time (a postponement). */
const sameSecond = (iso: string | null, unix: number) =>
  unix === 0 ? iso == null : iso != null && Math.floor(new Date(iso).getTime() / 1000) === unix

/**
 * Staff answering a review prompt: a match or a time a player set from the
 * thread, which is already live. Approve just clears the flag. Reject removes
 * the match, or puts the time back as it was before.
 */
async function answerReview(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const button = parseReviewButtonId(interaction.data?.custom_id ?? '')
  const threadId = interaction.channel_id ?? interaction.channel?.id
  if (!button || !threadId) return reply('This button isn’t supported.', true)
  if (!canSetMatchTime(interaction.member)) {
    return reply(
      'Only staff (Manage Threads, Manage Events or Administrator) can review this.',
      true
    )
  }
  const userId = interaction.member?.user?.id ?? null
  const [match, review] = await Promise.all([
    loadSettableMatch(button.matchId),
    loadReview(button.matchId),
  ])
  if (!match || !review) {
    return closePrompt(
      reviewClosedMessage('stale', 'This match', null, 'it’s no longer on the site')
    )
  }

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)
  const origin = siteOrigin(requestOrigin)

  if (button.kind === 'match') {
    const subject = `**${match.pairing}** created from this thread`
    if (!review.match)
      return closePrompt(reviewClosedMessage('stale', subject, null, 'already reviewed'))
    inBackground('review match', async () => {
      let body: unknown
      try {
        const reviewer = await profileForDiscordUser(userId)
        if (button.action === 'approve') {
          await settleReview(button.matchId, 'match', reviewer)
          body = reviewClosedMessage('approved', subject, userId)
        } else {
          const outcome = await removeThreadMatch(button.matchId, threadId, origin)
          body =
            outcome === 'played'
              ? reviewClosedMessage(
                  'stale',
                  subject,
                  null,
                  'it has been played, so edit it on the site'
                )
              : reviewClosedMessage(
                  'rejected',
                  subject,
                  userId,
                  'It’s off the site and Discord; run `/create-match` again to set it up correctly.'
                )
        }
      } catch (err) {
        console.error('review match failed:', err)
        return
      }
      await editOriginalResponse(appId, token, body)
    })
    return { type: Response.DeferredUpdate }
  }

  const subject = button.unix
    ? `The time <t:${button.unix}:F> for **${match.pairing}**`
    : `Postponing **${match.pairing}**`
  if (!review.time || !sameSecond(review.time.to, button.unix)) {
    return closePrompt(reviewClosedMessage('stale', subject, null, 'the time has changed since'))
  }
  if (!sameSecond(match.scheduled_at, button.unix)) {
    return closePrompt(reviewClosedMessage('stale', subject, null, 'the match was moved since'))
  }
  inBackground('review time', async () => {
    let body: unknown
    try {
      const reviewer = await profileForDiscordUser(userId)
      if (button.action === 'approve') {
        await settleReview(button.matchId, 'time', reviewer)
        body = reviewClosedMessage('approved', subject, userId)
      } else {
        const back = review.time!.from
        if (setTimeProblem(match)) {
          body = reviewClosedMessage('stale', subject, null, 'the match is over')
        } else if (button.unix === 0 && back && Date.parse(back) <= Date.now()) {
          // Restoring a time that has gone by would schedule the match in the past.
          body = reviewClosedMessage(
            'stale',
            subject,
            null,
            'its old time has passed; set a new one with `/set-time`'
          )
        } else {
          await setMatchTime({
            matchId: button.matchId,
            scheduledAt: back,
            actorProfileId: reviewer,
            origin,
          })
          await settleReview(button.matchId, 'time', reviewer)
          const unixBack = back ? Math.floor(new Date(back).getTime() / 1000) : null
          body = reviewClosedMessage(
            'rejected',
            subject,
            userId,
            unixBack
              ? `It’s back to <t:${unixBack}:F>.`
              : 'The match has no time again; set one with `/set-time`.'
          )
        }
      }
    } catch (err) {
      console.error('review time failed:', err)
      return
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredUpdate }
}

/**
 * `/link-match`: staff link any thread to any match. A player links only to a
 * match their team is in, and can't take a thread off another pair's open match.
 */
async function runLinkMatch(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const problem = linkMatchChannelProblem(interaction.channel, schedulingForumId())
  if (problem) return reply(problem, true)

  const value = interaction.data?.options?.find((o) => o.name === 'match')?.value
  const matchId = typeof value === 'string' ? value.trim() : ''
  if (!UUID_RE.test(matchId)) {
    return reply('Pick a match from the list as you type.', true)
  }

  const threadId = interaction.channel!.id
  const isStaff = canSetMatchTime(interaction.member)
  const [match, ownTeamIds, linkedId] = await Promise.all([
    loadSettableMatch(matchId),
    callerTeamIds(interaction),
    isStaff ? null : matchForThread(threadId),
  ])
  if (!match || match.approval_status !== 'approved') {
    return reply('That match isn’t on the site.', true)
  }
  const refusal = matchAccessProblem(match, isStaff, ownTeamIds)
  if (refusal) return reply(refusal, true)
  if (linkedId && linkedId !== matchId) {
    const linked = await loadSettableMatch(linkedId)
    const open = linked?.status === 'scheduled' || linked?.status === 'live'
    if (linked && open && matchAccessProblem(linked, isStaff, ownTeamIds)) {
      return reply(
        `This thread is already for **${linked.pairing}**. Only its players or staff can point it elsewhere.`,
        true
      )
    }
  }

  await linkThreadToMatch(threadId, matchId)

  const url = matchUrl(siteOrigin(requestOrigin), matchId)
  return reply(
    `🔗 Linked this thread to **${match.pairing}**: ${url}\n` +
      'Schedule updates for the match will post here, and a veto log pasted here is copied to the match.'
  )
}

/**
 * Approve or Reject on a time proposal (staff only). The button names the
 * match and the time, so it can't apply to another match if the thread is
 * re-linked; a time that has passed, or a match that's over, can't be approved.
 */
async function answerTimeProposal(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const button = parseTimeButtonId(interaction.data?.custom_id ?? '')
  const threadId = interaction.channel_id ?? interaction.channel?.id
  if (!button || !threadId) return reply('This button isn’t supported.', true)
  if (!canSetMatchTime(interaction.member)) {
    return reply(
      'Only staff (Manage Threads, Manage Events or Administrator) can answer this.',
      true
    )
  }
  const userId = interaction.member?.user?.id ?? null
  const match = await loadSettableMatch(button.matchId)
  const pairing = match?.pairing ?? 'this match'

  if (button.action === 'reject') {
    return closePrompt(timeProposalClosed('rejected', button.unix, pairing, userId))
  }

  const stale = (detail: string) =>
    closePrompt(timeProposalClosed('stale', button.unix, pairing, null, detail))
  const problem = setTimeProblem(match)
  if (problem) return stale(problem.replace(/.$/, '').toLowerCase())
  if ((await matchForThread(threadId)) !== button.matchId) {
    return stale('this thread is linked to a different match now')
  }
  if (button.unix * 1000 <= Date.now()) return stale('that time has passed')

  const { application_id: appId, token } = interaction
  if (!appId || !token) return reply('Discord sent an incomplete request. Try again.', true)

  inBackground('approve match time', async () => {
    let body: unknown
    try {
      await setMatchTime({
        matchId: button.matchId,
        scheduledAt: new Date(button.unix * 1000).toISOString(),
        actorProfileId: await profileForDiscordUser(userId ?? undefined),
        origin: siteOrigin(requestOrigin),
      })
      body = timeProposalClosed('approved', button.unix, pairing, userId)
    } catch (err) {
      console.error('approve match time failed:', err)
      // Leave the buttons up so it can be tried again.
      body = {
        content: `${timeProposalMessage(pairing, button.matchId, button.unix, null).content}
⚠️ Saving failed; nothing was changed. Try again in a minute.`,
      }
    }
    await editOriginalResponse(appId, token, body)
  })
  return { type: Response.DeferredUpdate }
}

/** Replace the prompt that holds the button. */
function closePrompt(data: { content: string } & Record<string, unknown>): InteractionResponse {
  return { type: Response.UpdateMessage, data }
}

/**
 * "Update veto" or "Keep current" on a veto prompt. The button carries a
 * fingerprint of the veto it was shown with; if the thread has moved on since,
 * the button no longer applies.
 */
async function answerVetoPrompt(interaction: Interaction): Promise<InteractionResponse> {
  const button = parseVetoButtonId(interaction.data?.custom_id ?? '')
  const threadId = interaction.channel_id ?? interaction.channel?.id
  if (!button || !threadId) return reply('This button isn’t supported.', true)

  const cursor = await loadCursor(threadId)
  const pending = cursor?.pending_lines ?? []
  if (!cursor?.match_id || pending.length === 0 || cursor.pending_hash !== button.hash) {
    return closePrompt(vetoPromptClosed('withdrawn', null))
  }
  if (!canAnswerVetoPrompt(interaction.member, cursor.pending_author_id)) {
    const who = cursor.pending_author_id ? `<@${cursor.pending_author_id}> or staff` : 'Staff'
    return reply(`Only ${who} can answer this.`, true)
  }
  const userId = interaction.member?.user?.id ?? null

  if (button.action === 'keep') {
    await saveCursor({ ...cursor, ...NO_PROMPT, dismissed_lines: pending })
    return closePrompt(vetoPromptClosed('kept', userId))
  }

  const current = await loadVetoImportState(cursor.match_id)
  if (
    !current ||
    !canReplaceVeto(current.lines, cursor.imported_lines, current.source === 'site') ||
    !(await updateImportedVeto(cursor.match_id, current, pending))
  ) {
    await saveCursor({ ...cursor, ...NO_PROMPT })
    return closePrompt(vetoPromptClosed('withdrawn', null))
  }
  await saveCursor({ ...cursor, ...NO_PROMPT, imported_lines: pending })
  return closePrompt(vetoPromptClosed('updated', userId, pending))
}

const SCRIM_DONE: Record<ScrimButton['action'], string> = {
  accept: '✅ Accepted. The scrim is booked; the thread will update in a moment.',
  decline: '❌ Declined. The thread will close in a moment.',
  withdraw: '↩️ Offer withdrawn. The thread will close in a moment.',
  cancel: '🚫 Scrim cancelled. The thread will close in a moment.',
  mod: '',
}

/** How often one scrim thread can call the mods. */
const MOD_CALL_WINDOW_MS = 10 * 60_000

/**
 * "Call a mod": ping the moderator roles into the thread. Mods can already open private
 * threads (Manage Threads) but aren't members, so nothing would tell them otherwise.
 * The thread is private, so whoever can click is a side of the scrim or staff already.
 */
async function callScrimMods(
  interaction: Interaction,
  offerId: string
): Promise<InteractionResponse> {
  const roles = scrimModRoleIds()
  if (!roles.length)
    return reply('No moderator role is set up for scrims yet. Ask staff directly.', true)
  try {
    await enforceRateLimit(`scrim-mod:${offerId}`, { limit: 1, windowMs: MOD_CALL_WINDOW_MS })
  } catch (err) {
    if (isHttpError(err) && err.status === 429)
      return reply('A mod was already called to this thread in the last 10 minutes.', true)
    throw err
  }
  const by = interaction.member?.user?.id
  return {
    type: Response.Message,
    data: {
      content:
        `🛡️ ${roles.map((id) => `<@&${id}>`).join(' ')} ` +
        `${by ? `<@${by}>` : 'Someone'} asked for a moderator in this scrim thread.`,
      // Ping the mod roles only; the caller is named, not notified.
      allowed_mentions: { parse: [], roles },
    },
  }
}

/**
 * Accept, Decline, Withdraw offer or Cancel scrim in an offer's thread. The clicker acts as
 * whatever side they act as on the site (their team if they captain one, else their own
 * pickup side), and the move runs through the same code as the site's buttons. The thread
 * itself is brought up to date by the scrim sync, kicked off here.
 */
async function answerScrimButton(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  const button = parseScrimButtonId(interaction.data?.custom_id ?? '')
  if (!button) return reply('This button isn’t supported.', true)
  if (!scrimsEnabled()) return reply('Scrims are switched off on the website right now.', true)
  if (button.action === 'mod') return callScrimMods(interaction, button.offerId)
  const discordId = interaction.member?.user?.id
  const { data: profile, error: profileError } = discordId
    ? await supabaseAdmin
        .from('profiles')
        .select('id, role')
        .eq('discord_id', discordId)
        .maybeSingle()
    : { data: null, error: null }
  if (profileError)
    return reply('Couldn’t check your account just now. Try again in a moment.', true)
  if (!profile) {
    return reply(
      'Sign in to the site with Discord once, so the bot knows which side you’re on.',
      true
    )
  }
  try {
    const side = await sideForProfile(profile)
    if (!side) return reply('Your account is restricted and can’t take part in scrims.', true)
    const move: Move =
      button.action === 'cancel'
        ? {
            kind: 'cancel',
            requestId: await requestIdOfOffer(button.offerId),
            offerId: button.offerId,
          }
        : {
            kind: button.action === 'withdraw' ? 'withdrawOffer' : button.action,
            offerId: button.offerId,
          }
    const result = await makeMove(side, move)
    if (!result.ok) {
      const forbidden =
        button.action === 'withdraw'
          ? 'Only the side that made this offer can withdraw it.'
          : button.action === 'cancel'
            ? 'Only the two sides of this scrim can cancel it.'
            : 'Only the side that posted the request can answer this offer.'
      return reply(result.reason === 'forbidden' ? forbidden : result.message, true)
    }
    kickScrimSync(requestOrigin)
    return reply(SCRIM_DONE[button.action], true)
  } catch (err) {
    if (isHttpError(err)) return reply(err.body.message, true)
    throw err
  }
}

export async function handleInteraction(
  interaction: Interaction,
  requestOrigin: string
): Promise<InteractionResponse> {
  if (interaction.type === InteractionType.Ping) return { type: Response.Pong }
  if (interaction.type === InteractionType.Component) {
    if (interaction.data?.custom_id?.startsWith('rv:')) {
      return answerReview(interaction, requestOrigin)
    }
    // Proposals posted before player times took effect at once.
    if (interaction.data?.custom_id?.startsWith('time:')) {
      return answerTimeProposal(interaction, requestOrigin)
    }
    if (interaction.data?.custom_id?.startsWith('scrim:')) {
      return answerScrimButton(interaction, requestOrigin)
    }
    return answerVetoPrompt(interaction)
  }

  const command = interaction.data?.name
  if (command === LINK_MATCH.name) {
    if (interaction.type === InteractionType.Autocomplete) {
      return autocompleteLinkMatch(interaction)
    }
    if (interaction.type === InteractionType.Command) {
      return runLinkMatch(interaction, requestOrigin)
    }
  }
  if (command === SET_TIME.name) {
    if (interaction.type === InteractionType.Autocomplete) return autocompleteSetTime(interaction)
    if (interaction.type === InteractionType.Command) return runSetTime(interaction, requestOrigin)
  }
  if (command === CREATE_MATCH.name) {
    if (interaction.type === InteractionType.Autocomplete) {
      return autocompleteCreateMatch(interaction)
    }
    if (interaction.type === InteractionType.Command) {
      return runCreateMatch(interaction, requestOrigin)
    }
  }
  if (command === POSTPONE.name && interaction.type === InteractionType.Command) {
    return runPostpone(interaction, requestOrigin)
  }
  if (command === CANCEL_MATCH.name && interaction.type === InteractionType.Command) {
    return runCancelMatch(interaction, requestOrigin)
  }
  if (command === STREAM.name && interaction.type === InteractionType.Command) {
    return runStream(interaction, requestOrigin)
  }
  if (command === MATCH_DMS.name && interaction.type === InteractionType.Command) {
    return runMatchDms(interaction)
  }
  return reply('This command isn’t supported.', true)
}

/** `/match-dms on|off`: anyone, anywhere in the server; the reply is private. */
async function runMatchDms(interaction: Interaction): Promise<InteractionResponse> {
  const userId = interaction.member?.user?.id
  if (!userId) return reply('Run `/match-dms` in the server, not in a DM.', true)
  const on = optionValue(interaction, 'setting') === 'on'
  try {
    await setMatchDmOptIn(userId, on)
  } catch (err) {
    console.error(err)
    return reply('Couldn’t save that. Try again in a minute.', true)
  }
  if (!on) {
    return reply('Match-day DMs are off. You’ll still be pinged in your match threads.', true)
  }
  const linked = await profileForDiscordUser(userId)
  return reply(
    [
      'Match-day DMs are on. On the morning of each of your matches, the bot will DM you the time and a link to the thread. Turn them off any time with `/match-dms off`.',
      'Make sure **Allow direct messages from server members** is on for this server (Privacy Settings), or the DM can’t reach you.',
      linked
        ? null
        : 'Your Discord account isn’t linked to a site profile yet, so the bot can’t tell which team you play for. Log in on the site with Discord to link it.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    true
  )
}
