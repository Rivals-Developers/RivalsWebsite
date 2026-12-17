// What the bot posts for scrims: the #scrims announcement of a request, and each offer's
// private thread (the prompt with its buttons, and a note on every status change). Pure.
import { escapeMarkdown } from '$lib/server/discord/embeds'
import type { BotMessage } from '$lib/server/discord-bot/threads'
import { SCRIM_THREAD_WINDOW_MS } from '$lib/scrims/rules'

/** A side as Discord shows it: its name, and the linked Discord accounts of who speaks for it. */
export type SideInfo = { name: string; discordIds: string[] }

/** The offer's status, plus the two ways time ends a thread. */
export type ThreadState =
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'withdrawn'
  | 'cancelled'
  | 'expired' // still pending when the offered time came
  | 'finished' // booked, and the scrim has been over long enough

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

export type ScrimButton = { action: 'accept' | 'decline' | 'withdraw' | 'cancel'; offerId: string }

export const scrimButtonId = (action: ScrimButton['action'], offerId: string) =>
  `scrim:${action}:${offerId}`

export function parseScrimButtonId(id: string): ScrimButton | null {
  const m =
    /^scrim:(accept|decline|withdraw|cancel):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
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
}

const unix = (d: Date) => Math.floor(+d / 1000)
const bold = (side: SideInfo) => `**${escapeMarkdown(side.name)}**`
const mention = (side: SideInfo) =>
  side.discordIds.length ? side.discordIds.map((id) => `<@${id}>`).join(' ') : bold(side)
const quote = (note: string) =>
  note.trim() ? `\n${escapeMarkdown(note.trim()).replace(/^/gm, '> ')}` : ''
const mapLine = (count: number, maps: string[]) =>
  `${count} map${count === 1 ? '' : 's'}${maps.length ? ` (${maps.join(', ')})` : ''}`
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
 * The thread's first message, edited as the offer moves. It mentions both sides once,
 * which pulls them into the thread; edits never ping again.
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
  return {
    content:
      `${mention(v.offerer)} → ${mention(v.requester)}\n` +
      `${bold(v.offerer)} offered to scrim ${bold(v.requester)}.\n` +
      offerTimeLine(v) +
      quote(v.note) +
      `\n${STATE_LINE[v.state](v)}` +
      (v.state === 'pending'
        ? `\n-# Chat here to work it out. ${escapeMarkdown(v.requester.name)} can accept or decline; ${escapeMarkdown(v.offerer.name)} can withdraw.`
        : ''),
    components: [{ type: 1, components: [...actions, link('Scrim board', v.url)] }],
    allowed_mentions: { parse: [], users: [...v.offerer.discordIds, ...v.requester.discordIds] },
  }
}

const NOTE: Record<ThreadState, (v: OfferThreadView) => string> = {
  pending: (v) => `↩️ ${bold(v.requester)} put this offer back on the table.`,
  accepted: (v) =>
    `✅ ${mention(v.offerer)} ${mention(v.requester)} you're booked for ${offerTime(v)}. ` +
    'Sort out the lobby here; this thread closes 6 hours after the start.',
  declined: (v) => `❌ ${bold(v.requester)} declined this offer. Closing the thread.`,
  withdrawn: (v) => `↩️ ${bold(v.offerer)} withdrew this offer. Closing the thread.`,
  cancelled: () => '🚫 This booking was cancelled. Closing the thread.',
  expired: () => '⌛ The offered time passed without an answer. Closing the thread.',
  finished: () => '🏁 Scrim time is over. Closing the thread. GGs!',
}

/** Posted in the thread when the offer moves to `v.state`; only a booking pings. */
export function stateNote(v: OfferThreadView): BotMessage {
  return {
    content: NOTE[v.state](v),
    allowed_mentions: {
      parse: [],
      users: v.state === 'accepted' ? [...v.offerer.discordIds, ...v.requester.discordIds] : [],
    },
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
