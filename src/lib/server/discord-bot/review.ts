import { normalizeTwitchUrl } from '$lib/server/discord-events/plan'
import type { BotMessage } from './threads'

/**
 * Thread-first scheduling, the pure part. Matches are scheduled freely, so a
 * team opens its own thread in the scheduling forum and, from inside it,
 * creates the match (`/create-match`), sets its time (`/set-time`) and adds a
 * stream (`/stream`). What players do takes effect at once, so a last-minute
 * match never waits on staff, and is flagged for review on the match
 * (`matches.discord_review`) with Approve / Reject buttons in the thread.
 */

export {
  clearReview,
  readReview,
  reviewLabel,
  type DiscordReview,
  type ReviewEntry,
  type TimeReview,
} from '$lib/matches/discordReview'

// ---------------------------------------------------------------------------
// Buttons

/** `rv:match:<approve|reject>:<match id>`, on a match created from a thread. */
export function matchReviewButtonId(action: 'approve' | 'reject', matchId: string): string {
  return `rv:match:${action}:${matchId}`
}

/**
 * `rv:time:<approve|reject>:<match id>:<new unix>:<previous unix or 0>`, on a
 * time set from a thread. Reject puts the previous time back, and only while
 * the match still has the time the button was posted with. A new unix of 0 is
 * a postponement: the time was taken off.
 */
export function timeReviewButtonId(
  action: 'approve' | 'reject',
  matchId: string,
  unix: number,
  previousUnix: number | null
): string {
  return `rv:time:${action}:${matchId}:${unix}:${previousUnix ?? 0}`
}

export type ReviewButton =
  | { kind: 'match'; action: 'approve' | 'reject'; matchId: string }
  | {
      kind: 'time'
      action: 'approve' | 'reject'
      matchId: string
      unix: number
      previousUnix: number | null
    }

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

export function parseReviewButtonId(customId: string): ReviewButton | null {
  const match = new RegExp(`^rv:match:(approve|reject):(${UUID})$`, 'i').exec(customId)
  if (match) {
    return { kind: 'match', action: match[1] as 'approve' | 'reject', matchId: match[2]! }
  }
  const time = new RegExp(
    `^rv:time:(approve|reject):(${UUID}):(0|\\d{9,11}):(\\d{1,11})$`,
    'i'
  ).exec(customId)
  if (!time) return null
  const previous = Number(time[4])
  return {
    kind: 'time',
    action: time[1] as 'approve' | 'reject',
    matchId: time[2]!,
    unix: Number(time[3]),
    previousUnix: previous > 0 ? previous : null,
  }
}

function reviewButtons(approveId: string, rejectId: string, rejectLabel: string) {
  return [
    {
      type: 1,
      components: [
        { type: 2, style: 3, label: 'Approve', custom_id: approveId },
        { type: 2, style: 4, label: rejectLabel, custom_id: rejectId },
      ],
    },
  ]
}

const NO_PINGS = { parse: [] as string[] }
const STAFF_NOTE = '-# Staff (Manage Threads, Manage Events or Administrator) can review it.'

// ---------------------------------------------------------------------------
// Links

/**
 * The match's veto, posted when the match is created. The veto board lives on
 * the match page itself (VetoPanel, anchored at #veto); there is no separate
 * veto page.
 */
export function vetoUrl(origin: string, matchId: string): string {
  return `${origin}/matches/${matchId}#veto`
}

export type StreamLink = { platform: 'twitch' | 'youtube' | 'kick'; url: string }

const YOUTUBE_RE =
  /^(?:https?:\/\/)?(?:www\.|m\.)?(?:youtube\.com\/(?:@[\w.-]+|channel\/[\w-]+|c\/[\w.-]+|watch\?v=[\w-]+|live\/[\w-]+)|youtu\.be\/[\w-]+)\S*$/i
const KICK_RE = /^(?:https?:\/\/)?(?:www\.)?kick\.com\/([A-Za-z0-9_-]{2,25})\/?$/i

/** A Twitch, YouTube or Kick link in a canonical form, or null. */
export function parseStreamLink(value: string): StreamLink | null {
  const text = value.trim().replace(/^<|>$/g, '')
  const twitch = normalizeTwitchUrl(text)
  if (twitch) return { platform: 'twitch', url: twitch }
  const kick = KICK_RE.exec(text)
  if (kick) return { platform: 'kick', url: `https://kick.com/${kick[1]!.toLowerCase()}` }
  if (YOUTUBE_RE.test(text)) {
    return { platform: 'youtube', url: /^https?:\/\//i.test(text) ? text : `https://${text}` }
  }
  return null
}

// ---------------------------------------------------------------------------
// Who may create a match

export type CreatorTeam = { id: string; name: string }

/**
 * The two sides of a new match: the creator's own team against `opponent`.
 * Staff may name both teams instead. Returns why not, as a reply, otherwise.
 */
export function pickMatchTeams(input: {
  isStaff: boolean
  /** The active-season teams the creator is rostered on. */
  ownTeams: CreatorTeam[]
  /** The `team` option, if given. */
  team: CreatorTeam | null
  opponent: CreatorTeam
}): { ok: true; teamA: CreatorTeam; teamB: CreatorTeam } | { ok: false; error: string } {
  const { isStaff, ownTeams, team, opponent } = input
  let teamA: CreatorTeam | null = null
  if (team) {
    if (!isStaff && !ownTeams.some((t) => t.id === team.id)) {
      return { ok: false, error: `You’re not on **${team.name}**’s roster this season.` }
    }
    teamA = team
  } else if (ownTeams.length === 1) {
    teamA = ownTeams[0]!
  } else if (ownTeams.length > 1) {
    const other = ownTeams.filter((t) => t.id !== opponent.id)
    if (other.length === 1) teamA = other[0]!
    else return { ok: false, error: 'You’re on more than one team; pick yours with `team`.' }
  } else if (isStaff) {
    return { ok: false, error: 'Pick both teams: set `team` as well as `opponent`.' }
  } else {
    return {
      ok: false,
      error:
        'Only players rostered on one of the two teams can create the match. ' +
        'Link your Discord on the site (Account) if you are.',
    }
  }
  if (teamA.id === opponent.id) return { ok: false, error: 'A team can’t play itself.' }
  return { ok: true, teamA, teamB: opponent }
}

// ---------------------------------------------------------------------------
// Messages

/** The reply to `/create-match`: the match, its veto, its time and, from a player, review buttons. */
export function matchCreatedMessage(input: {
  pairing: string
  bestOf: number
  outOfGroup: boolean
  matchId: string
  matchUrl: string
  vetoUrl: string
  unix: number | null
  creatorId: string | null
  needsReview: boolean
}): BotMessage {
  const who = input.creatorId ? ` by <@${input.creatorId}>` : ''
  const lines = [
    `🆕 **${input.pairing}** (Bo${input.bestOf}${input.outOfGroup ? ', out of group' : ''}) created${who}: ${input.matchUrl}`,
    `🗺️ Map veto: ${input.vetoUrl}`,
    input.unix
      ? `🕒 Starts <t:${input.unix}:F> (<t:${input.unix}:R>).`
      : '🕒 No time yet. Set it with `/set-time` once you agree one.',
    'Add a stream with `/stream`.',
  ]
  if (input.needsReview) {
    lines.push(
      '-# It’s live on the site now. Staff (Manage Threads, Manage Events or Administrator) can review it.'
    )
  }
  return {
    content: lines.join('\n'),
    components: input.needsReview
      ? reviewButtons(
          matchReviewButtonId('approve', input.matchId),
          matchReviewButtonId('reject', input.matchId),
          'Reject & remove'
        )
      : [],
    allowed_mentions: NO_PINGS,
  }
}

/** The reply to a player's `/set-time`: already saved, with buttons to keep or undo it. */
export function timeSetForReviewMessage(input: {
  pairing: string
  matchId: string
  unix: number
  previousUnix: number | null
  setterId: string | null
}): BotMessage {
  const who = input.setterId ? `<@${input.setterId}> ` : ''
  const was = input.previousUnix ? ` (was <t:${input.previousUnix}:F>)` : ''
  return {
    content:
      `🕒 ${who}set **${input.pairing}** for <t:${input.unix}:F> (<t:${input.unix}:R>)${was}.\n` +
      'The match page, the Discord event and the schedule post are updated.\n' +
      STAFF_NOTE,
    components: reviewButtons(
      timeReviewButtonId('approve', input.matchId, input.unix, input.previousUnix),
      timeReviewButtonId('reject', input.matchId, input.unix, input.previousUnix),
      input.previousUnix ? 'Reject & revert' : 'Reject & clear'
    ),
    allowed_mentions: NO_PINGS,
  }
}

/**
 * The reply to `/postpone`: the match stays on with no time, its Discord event
 * comes down, and a new time is set with `/set-time` once agreed. A player's
 * postponement gets the same Approve / Reject buttons as a player's time.
 */
export function matchPostponedMessage(input: {
  pairing: string
  matchId: string
  previousUnix: number
  postponerId: string | null
  reason: string
  /** Staff postpone outright; anyone else's goes to staff for review. */
  review: boolean
}): BotMessage {
  const who = input.postponerId ? ` by <@${input.postponerId}>` : ''
  const reason = input.reason ? `\nReason: ${input.reason}` : ''
  return {
    content:
      `⏸️ **${input.pairing}** is postponed${who} (was <t:${input.previousUnix}:F>).${reason}\n` +
      'It’s still on, with no time for now: the Discord event is removed and the match page shows it unscheduled. ' +
      'Set the new time with `/set-time` once it’s agreed.' +
      (input.review ? `\n${STAFF_NOTE}` : ''),
    components: input.review
      ? reviewButtons(
          timeReviewButtonId('approve', input.matchId, 0, input.previousUnix),
          timeReviewButtonId('reject', input.matchId, 0, input.previousUnix),
          'Reject & restore time'
        )
      : [],
    allowed_mentions: NO_PINGS,
  }
}

/** What a review prompt turns into once answered, or once it no longer applies. */
export function reviewClosedMessage(
  outcome: 'approved' | 'rejected' | 'stale',
  subject: string,
  userId: string | null,
  detail?: string
): BotMessage {
  const by = userId ? ` by <@${userId}>` : ''
  const content =
    outcome === 'approved'
      ? `✅ ${subject}, approved${by}.`
      : outcome === 'rejected'
        ? `❌ ${subject}, rejected${by}.${detail ? ` ${detail}` : ''}`
        : `${subject}. This review no longer applies${detail ? `: ${detail}` : ''}.`
  return { content, components: [], allowed_mentions: NO_PINGS }
}

/** The reply to `/stream`. */
export function streamSetMessage(
  pairing: string,
  link: StreamLink,
  setterId: string | null
): BotMessage {
  const who = setterId ? ` by <@${setterId}>` : ''
  const where =
    link.platform === 'twitch' ? 'the match page and the Discord event' : 'the match page'
  return {
    content: `📺 Stream for **${pairing}** set${who}: <${link.url}>\nIt’s on ${where}.`,
    allowed_mentions: NO_PINGS,
  }
}
