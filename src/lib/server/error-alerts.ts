import { dev } from '$app/env'
import { waitUntil } from '@vercel/functions'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { isDryRun, webhookUrlFor } from '#lib/server/discord/config.ts'
import { executeWebhook } from '#lib/server/discord/webhook.ts'

/*
 * Every handled failure on the server ends in `console.error('what failed:', err)`, which only
 * shows up in the Vercel logs. This copies those to a private Discord channel
 * (DISCORD_WEBHOOK_ALERTS), each kind of error at most once an hour.
 */

const REPEAT_MS = 60 * 60_000
/** Most alerts one server instance sends in an hour, for when everything breaks at once. */
const MAX_PER_HOUR = 20

type LogError = (...args: unknown[]) => void

const seen = new Map<string, number>()

/** Ids, numbers and quoted values differ between two of the same error; the rest doesn't. */
export function alertKey(text: string): string {
  return text
    .split('\n')[0]!
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '#')
    .replace(/\d+/g, '#')
    .replace(/"[^"]*"/g, '"…"')
    .slice(0, 200)
}

/**
 * The label and the error's message, with links and addresses cut out: neither a webhook's
 * secret nor someone's email belongs in a channel. Rows and stack traces stay in the logs.
 */
export function describeError(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg.split('\n')[0]
      if (Array.isArray(arg)) return arg.filter((v) => typeof v === 'string').join('; ')
      const message = (arg as { message?: unknown } | null | undefined)?.message
      return typeof message === 'string' ? message : ''
    })
    .filter(Boolean)
    .join(' ')
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(/\S+@\S+\.\w+/g, '[email]')
    .slice(0, 1000)
}

/**
 * Noise that needs no action, matched against `describeError`'s text. It stays in the Vercel
 * logs. Keep each pattern narrow: timeouts, dropped connections and Node's other warnings
 * (memory leaks, unhandled rejections) can be real faults, so they still alert.
 */
const HARMLESS = [
  // Node announcing that a dependency uses an experimental or outdated feature.
  /^\(node:\d+\) (\[\w+\] )?(Experimental|Deprecation)Warning: /,
  /^\(Use `node --trace-(warnings|deprecation) /,
  // The visitor closed the page or lost connection before the request finished.
  /^Unhandled error in .*: aborted$/,
  /^Unhandled error in .*: Invalid state: Controller is already closed$/,
  // The visitor pressed Cancel on the sign-in screen. Other denials can be a broken login.
  /^Auth0 error: access_denied (User did not authorize the request|The resource owner or authorization server denied the request)\.?$/,
]

export function isHarmless(text: string): boolean {
  return HARMLESS.some((pattern) => pattern.test(text))
}

/** Claims the alert here, synchronously, so a failure inside the alert can't alert forever. */
export function claimAlert(key: string, now = Date.now()): boolean {
  for (const [k, at] of seen) if (now - at >= REPEAT_MS) seen.delete(k)
  if (seen.has(key) || seen.size >= MAX_PER_HOUR) return false
  seen.set(key, now)
  return true
}

async function sendAlert(text: string, key: string, logError: LogError) {
  const url = webhookUrlFor('alerts')
  if (!url) return
  // Other instances share the hour through the database. If it is down, send anyway.
  const { data } = await supabaseAdmin.rpc('consume_rate_limit', {
    p_key: `alert:${key}`,
    p_limit: 1,
    p_window_ms: REPEAT_MS,
  })
  if (typeof data === 'number' && data > 0) return
  const sent = await executeWebhook(url, {
    embeds: [
      {
        title: 'Site error',
        description: `\`\`\`\n${text.replaceAll('```', "'''")}\n\`\`\``,
        color: 0xf87171,
        timestamp: new Date().toISOString(),
        footer: { text: 'Full details are in the Vercel logs. Repeats are muted for an hour.' },
      },
    ],
  })
  if (!sent) logError('An error alert was not delivered to Discord')
}

let installed = false

/**
 * Copy server errors to Discord from now on. Off in dry-run mode and on every dev server: a dev
 * server can hold the real webhook, and errors from half-saved code are not site errors.
 */
export function installErrorAlerts() {
  if (installed || dev || isDryRun()) return
  installed = true
  const logError = console.error.bind(console)
  console.error = (...args: unknown[]) => {
    logError(...args)
    try {
      const text = describeError(args)
      if (!text || isHarmless(text)) return
      const key = alertKey(text)
      if (!claimAlert(key)) return
      const sending = sendAlert(text, key, logError).catch((err) =>
        logError('An error alert failed:', err)
      )
      waitUntil(sending)
    } catch (err) {
      // Logging must never break the request that logged.
      logError('An error alert failed:', err)
    }
  }
}

/** Test helper. */
export function __resetAlerts() {
  seen.clear()
}
