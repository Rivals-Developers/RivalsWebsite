// What the bot posts for scrims: the #scrims announcement of a request, and each offer's
// private thread (the prompt with its buttons, and a note on every status change). Pure.
import { escapeMarkdown } from '#lib/server/discord/embeds.ts'
import { isRoleId } from '#lib/server/discord/team-pings.ts'
import type { BotMessage } from '#lib/server/discord-bot/threads.ts'
import { SCRIM_THREAD_WINDOW_MS } from '#lib/scrims/rules.ts'

/**
 * A side as Discord shows it: its name, the linked Discord accounts of who speaks for it, and its
 * team's role when a team made the row. A role is pinged instead of the accounts, and Discord adds
 * everyone who has it to the thread.
 */
export type SideInfo = {
  name: string
  discordIds: string[]
  roleId?: string | null
  /** Site accounts of who speaks for it, notified when the thread opens. */
  profileIds?: string[]
  /**
   * The side's whole league team, added and pinged once the scrim is booked, whoever made the row:
   * its role, or every rostered player with a linked account. Unset for a side with no team.
   */
  team?: Pick<SideInfo, 'discordIds' | 'roleId' | 'profileIds'>
}

/** The side with its whole team, when it has one. */
const wholeSide = (side: SideInfo): SideInfo => ({ ...side, ...side.team })
/** Only who speaks for the side. Never its role: pinging one adds the whole team to the thread. */
const speakers = (side: SideInfo): SideInfo => ({ ...side, roleId: null })

/** The offer's status, plus the two ways time ends a thread. */
export type ThreadState =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'withdrawn'
  | 'cancelled'
  | 'expired' // still pending when the offered time came
  | 'finished' // booked, and the scrim has been over long enough

/** Who belongs in the thread: the whole team once the offer was accepted, its speakers until then. */
export const threadSide = (side: SideInfo, state: ThreadState): SideInfo =>
  state === 'accepted' || state === 'cancelled' || state === 'finished'
    ? wholeSide(side)
    : speakers(side)

/** Where an offer's thread should be: what it last told the sides, and whether it's open. */
export function threadState(status: string, proposedAt: Date, now: Date) {
  const state = (
    status === 'pending' && proposedAt <= now
      ? 'expired'
      : status === 'accepted' && +proposedAt <= +now - SCRIM_THREAD_WINDOW_MS
        ? 'finished'
        : status
  ) as ThreadState
  return { state, open: state === 'pending' || state === 'accepted' }
}

export type ScrimButton = {
  action: 'accept' | 'decline' | 'withdraw' | 'cancel' | 'mod'
  offerId: string
}

export const scrimButtonId = (action: ScrimButton['action'], offerId: string) =>
  `scrim:${action}:${offerId}`

export function parseScrimButtonId(id: string): ScrimButton | null {
  const m =
    /^scrim:(accept|decline|withdraw|cancel|mod):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
      id
    )
  return m ? { action: m[1] as ScrimButton['action'], offerId: m[2]! } : null
}

export type OfferThreadView = {
  offerId: string
  state: ThreadState
  proposedAt: Date
  blockCount?: number
  note: string
  mapCount: number
  maps: string[]
  requester: SideInfo
  offerer: SideInfo
  /** The scrim board. */
  url: string
  /** Show "Call a mod": a moderator role is set up to ping. */
  modHelp?: boolean
}

const unix = (d: Date) => Math.floor(+d / 1000)
const bold = (side: SideInfo) => `**${escapeMarkdown(side.name)}**`
/** The side's team role, else its people; '' when it has neither. */
const mentions = (side: SideInfo) =>
  isRoleId(side.roleId) ? `<@&${side.roleId}>` : side.discordIds.map((id) => `<@${id}>`).join(' ')
const mention = (side: SideInfo) => mentions(side) || bold(side)
/** Lets exactly what `mentions` names be pinged. */
const allow = (...sides: SideInfo[]): BotMessage['allowed_mentions'] => {
  const roles = [...new Set(sides.map((side) => side.roleId).filter(isRoleId))]
  // Discord refuses a message that lists the same user twice.
  const users = [
    ...new Set(sides.flatMap((side) => (isRoleId(side.roleId) ? [] : side.discordIds))),
  ]
  return { parse: [], users, ...(roles.length ? { roles } : {}) }
}
const quote = (note: string) =>
  note.trim() ? `\n${escapeMarkdown(note.trim()).replace(/^/gm, '> ')}` : ''
const mapLine = (count: number, maps: string[]) =>
  `${count} map${count === 1 ? '' : 's'}${
    !maps.length ? '' : maps.length > count ? ` from ${maps.join(', ')}` : ` (${maps.join(', ')})`
  }`
const button = (style: number, label: string, custom_id: string) => ({
  type: 2,
  style,
  label,
  custom_id,
})
const link = (label: string, url: string) => ({ type: 2, style: 5, label, url })

/** Discord caps thread names at 100 characters. */
export const threadName = (view: Pick<OfferThreadView, 'requester' | 'offerer'>) =>
  `Scrim: ${view.offerer.name} vs ${view.requester.name}`.slice(0, 100)

const STATE_LINE: Record<ThreadState, (v: OfferThreadView) => string> = {
  pending: (v) => `⏳ Waiting for ${bold(v.requester)} to accept or decline.`,
  accepted: () => '✅ **Booked.**',
  declined: () => '❌ Declined.',
  withdrawn: () => '↩️ Withdrawn.',
  cancelled: () => '🚫 Booking cancelled.',
  expired: () => '⌛ The time passed without an answer.',
  finished: () => '🏁 Played.',
}

/**
 * The thread's first message, edited as the offer moves. It mentions whoever belongs in the
 * thread (see threadSide), which pulls them in; edits never ping again.
 */
const offerTime = (v: Pick<OfferThreadView, 'proposedAt' | 'blockCount'>) =>
  `<t:${unix(v.proposedAt)}:F>` +
  (v.blockCount ? ` – <t:${unix(v.proposedAt) + 3600 * v.blockCount}:t>` : '')
export function offerTimeLine(
  v: Pick<OfferThreadView, 'proposedAt' | 'blockCount' | 'maps' | 'mapCount'>
) {
  const t = unix(v.proposedAt)
  return `🕒 ${offerTime(v)} (<t:${t}:R>) · ${mapLine(v.blockCount ?? v.mapCount, v.blockCount && v.blockCount < v.mapCount ? [] : v.maps)}`
}

export function offerPrompt(v: OfferThreadView): BotMessage {
  const [offerer, requester] = [threadSide(v.offerer, v.state), threadSide(v.requester, v.state)]
  const actions =
    v.state === 'pending'
      ? [
          button(3, 'Accept', scrimButtonId('accept', v.offerId)),
          button(4, 'Decline', scrimButtonId('decline', v.offerId)),
          button(2, 'Withdraw offer', scrimButtonId('withdraw', v.offerId)),
        ]
      : v.state === 'accepted'
        ? [button(4, 'Cancel scrim', scrimButtonId('cancel', v.offerId))]
        : []
  // While the thread is live, either side can pull a moderator in.
  if (v.modHelp && actions.length)
    actions.push(button(2, 'Call a mod', scrimButtonId('mod', v.offerId)))
  return {
    content:
      `${mention(offerer)} → ${mention(requester)}\n` +
      `${bold(v.offerer)} offered to scrim ${bold(v.requester)}.\n` +
      offerTimeLine(v) +
      quote(v.note) +
      `\n${STATE_LINE[v.state](v)}` +
      (v.state === 'pending'
        ? `\n-# Chat here to work it out. ${escapeMarkdown(v.requester.name)} can accept or decline; ${escapeMarkdown(v.offerer.name)} can withdraw.`
        : ''),
    components: [{ type: 1, components: [...actions, link('Scrim board', v.url)] }],
    allowed_mentions: allow(offerer, requester),
  }
}

/** `@` mentions for these sides, then a space; '' when there is nobody to mention. */
const ping = (...sides: SideInfo[]) => {
  const text = sides.map(mentions).filter(Boolean).join(' ')
  return text && `${text} `
}

/**
 * Who each note is for. Players may never open the site, so every change that needs them to
 * act or plan pings them on Discord: the side it happened to, or both when it's the booking.
 * The booking brings in both whole teams; before it, only the sides' speakers are pinged.
 */
const NOTIFY: Record<ThreadState, (v: OfferThreadView) => SideInfo[]> = {
  pending: (v) => [speakers(v.offerer)],
  accepted: (v) => [wholeSide(v.offerer), wholeSide(v.requester)],
  declined: (v) => [speakers(v.offerer)],
  withdrawn: (v) => [speakers(v.requester)],
  cancelled: (v) => [v.offerer, v.requester],
  expired: (v) => [speakers(v.offerer), speakers(v.requester)],
  finished: () => [],
}

const NOTE: Record<ThreadState, (v: OfferThreadView) => string> = {
  pending: (v) => `↩️ ${bold(v.requester)} put this offer back on the table.`,
  accepted: (v) =>
    `✅ You're booked for ${offerTime(v)}. ` +
    'Sort out the lobby here; this thread closes 6 hours after the start.',
  declined: (v) => `❌ ${bold(v.requester)} declined this offer. Closing the thread.`,
  withdrawn: (v) => `↩️ ${bold(v.offerer)} withdrew this offer. Closing the thread.`,
  cancelled: () => '🚫 This booking was cancelled. Closing the thread.',
  expired: () => '⌛ The offered time passed without an answer. Closing the thread.',
  finished: () => '🏁 Scrim time is over. Closing the thread. GGs!',
}

/** Posted in the thread when the offer moves to `v.state`, pinging the side(s) it concerns. */
export function stateNote(v: OfferThreadView): BotMessage {
  const notify = NOTIFY[v.state](v)
  return {
    content: ping(...notify) + NOTE[v.state](v),
    allowed_mentions: allow(...notify),
  }
}

/** How long before a booked scrim starts its thread gets a reminder. */
export const REMINDER_LEAD_MS = 60 * 60_000

/** Posted once in a booked scrim's thread shortly before it starts, pinging both sides. */
export function reminderNote(v: OfferThreadView): BotMessage {
  return {
    content:
      ping(v.offerer, v.requester) +
      `⏰ ${bold(v.offerer)} vs ${bold(v.requester)} starts <t:${unix(v.proposedAt)}:R>. ` +
      "Can't make it? Cancel from the pinned message so the other side knows.",
    allowed_mentions: allow(v.offerer, v.requester),
  }
}

/** The #scrims post for a new request. No pings; the link goes to the board to offer a time. */
export function requestAnnouncement(r: {
  side: SideInfo
  windowStart: Date
  windowEnd: Date
  mapCount: number
  maps: string[]
  note: string
  url: string
}): BotMessage {
  return {
    content:
      `📣 ${bold(r.side)} is looking for a scrim\n` +
      `🗓️ <t:${unix(r.windowStart)}:F> – <t:${unix(r.windowEnd)}:t> · ${mapLine(r.mapCount, r.maps)}` +
      quote(r.note),
    components: [{ type: 1, components: [link('Send an offer', r.url)] }],
    allowed_mentions: { parse: [] },
  }
}
