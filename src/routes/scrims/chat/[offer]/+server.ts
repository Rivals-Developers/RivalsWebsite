import { scrimsEnabled } from '#lib/scrims/enabled.ts'
import { createHash } from 'node:crypto'
import { dev } from '$app/env'
import { error, json } from '@sveltejs/kit'
import { requireProfile } from '#lib/server/auth/profile.ts'
import { enforceLocalRateLimit, enforceRateLimit } from '#lib/server/rate-limit.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { getActiveMemberships, isCaptainLike } from '#lib/server/teams/membership.ts'
import { sideForProfile } from '#lib/server/scrims/sides.ts'
import { threadState } from '#lib/server/scrims/thread-messages.ts'
import { previewConfig } from '#lib/server/scrims/test-preview.ts'
import { isUuid } from '#lib/server/scrims/store.ts'
import { discordConfig, listMessages, sendMessage } from '#lib/server/discord-events/api.ts'
import type { RequestHandler, RequestEvent } from './$types'

/** Discord is outside the site: its failures (errors, timeouts) are a 502 for the chat, not a 500. */
async function fromDiscord<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (err) {
    console.warn('Scrim chat: Discord call failed:', (err as Error).message)
    error(502, 'Discord did not answer. Try again in a moment.')
  }
}

async function access({ locals, params, url }: RequestEvent) {
  if (!scrimsEnabled()) error(404)
  if (!isUuid(params.offer)) error(404)
  const profile = await requireProfile(locals.user)
  const [side, memberships, { data: o, error: e }] = await Promise.all([
    sideForProfile(profile),
    getActiveMemberships(profile.id),
    supabaseAdmin
      .from('scrim_offers')
      .select(
        'id,team_id,profile_id,created_by,status,note,proposed_at,discord_thread_id,thread_closed_at,request:scrim_requests!scrim_offers_request_id_fkey(team_id,profile_id,status,accepted_offer_id)'
      )
      .eq('id', params.offer)
      .maybeSingle(),
  ])
  if (!side) error(403)
  if (
    side.column === 'team_id' &&
    !memberships.some((m) => m.team_id === side.id && isCaptainLike(m.role))
  )
    error(403, 'Only team captains and managers can use team chat.')
  if (e) error(503, 'Could not check the offer.')
  const r = Array.isArray(o?.request) ? o.request[0] : o?.request
  // Their side now, or their own pickup side from before they captained.
  const mine = (row: { team_id: string | null; profile_id: string | null }) =>
    row[side.column] === side.id || row.profile_id === profile.id
  if (!o || !r || (!mine(o) && !mine(r))) error(404)
  const solo =
    dev &&
    o.note === '[test]' &&
    ['localhost', '127.0.0.1'].includes(url.hostname) &&
    previewConfig()
  if (solo && o.created_by !== profile.id) error(403)
  if (
    o.thread_closed_at ||
    !threadState(o.status, new Date(o.proposed_at), new Date()).open ||
    (o.status === 'accepted'
      ? r.status !== 'booked' || r.accepted_offer_id !== o.id
      : r.status !== 'open')
  )
    error(410, 'This conversation has closed.')
  const config = solo || discordConfig()
  if (!config) error(503, 'Discord is unavailable.')
  if (!o.discord_thread_id)
    error(409, 'Waiting for the private thread. Check your Discord account link if this continues.')
  return {
    config,
    id: o.discord_thread_id,
    profileId: profile.id,
    name: solo
      ? 'Solo tester'
      : (profile.display_name || 'Captain').replace(/[\r\n*@<>]/g, '').slice(0, 64),
  }
}

/**
 * Both sides (and each of their tabs) poll every couple of seconds. One Discord read per thread
 * serves them all for a moment (longer than the 2s poll so steady polling shares reads), and
 * `POST` drops the cache immediately so the sender sees their own message right away.
 */
const HISTORY_TTL_MS = 2_500
const historyCache = new Map<string, { at: number; rows: ReturnType<typeof listMessages> }>()
function cachedMessages(config: Parameters<typeof listMessages>[0], threadId: string) {
  const now = Date.now()
  for (const [key, entry] of historyCache)
    if (now - entry.at > HISTORY_TTL_MS) historyCache.delete(key)
  const hit = historyCache.get(threadId)
  if (hit) return hit.rows
  const rows = listMessages(config, threadId, 100)
  historyCache.set(threadId, { at: now, rows })
  // A failed read isn't kept: the next poll asks Discord again.
  rows.catch(() => historyCache.delete(threadId))
  return rows
}

const headers = { 'cache-control': 'private, no-store' }
export const GET: RequestHandler = async (event) => {
  const { config, id, profileId } = await access(event)
  // Room for a few open tabs or devices at the 2s poll.
  enforceLocalRateLimit(`scrim-chat-read:${profileId}`, { limit: 150, windowMs: 60_000 })
  if (event.url.searchParams.has('live')) {
    if (dev) {
      const { liveChat } = await import('#lib/server/scrims/live-chat.ts')
      return liveChat(config, id, event.request.signal)
    }
    error(404)
  }
  const rows = await fromDiscord(() => cachedMessages(config, id))
  const messages = rows.flatMap((row) => {
    if (!row.content || !row.author) return []
    const web = row.author.bot && /^\*\*(.+?) · Website\*\*\n([\s\S]+)$/.exec(row.content)
    if (row.author.bot && !web) return []
    return [
      {
        id: row.id,
        author: web ? web[1] : row.author.global_name || row.author.username || 'Discord user',
        text: web ? web[2] : row.content,
        source: web ? 'Website' : 'Discord',
        time: row.timestamp,
      },
    ]
  })
  const history = {
    messages,
    url: `https://discord.com/channels/${config.guildId}/${id}`,
    pollMs: dev ? 0 : 2000,
  }
  const etag = '"' + createHash('sha256').update(JSON.stringify(history)).digest('base64url') + '"'
  if (event.request.headers.get('if-none-match') === etag)
    return new Response(null, { status: 304, headers: { ...headers, etag } })
  return json(history, { headers: { ...headers, etag } })
}

export const POST: RequestHandler = async (event) => {
  if (event.request.headers.get('origin') !== event.url.origin) error(403)
  const { config, id, profileId, name } = await access(event)
  const text = (await event.request.text()).trim()
  if (!text || text.length > 1500) error(400, 'Enter 1–1,500 characters.')
  await enforceRateLimit(`scrim-chat-send:${profileId}`, {
    limit: 20,
    windowMs: 60_000,
    message: 'You are sending messages too fast. Slow down and try again.',
  })
  const sent = await fromDiscord(() =>
    sendMessage(config, id, {
      content: `**${name} · Website**\n${text}`,
      allowed_mentions: { parse: [] },
      flags: 4,
    })
  )
  // The sender's next poll should include what they just sent.
  historyCache.delete(id)
  return json(
    {
      sent: true,
      message: { id: sent.id, author: name, source: 'Website', text, time: sent.timestamp },
    },
    { headers }
  )
}
