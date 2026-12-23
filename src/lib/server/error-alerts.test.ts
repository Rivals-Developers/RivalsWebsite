import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  env: { DISCORD_WEBHOOK_ALERTS: 'https://discord.com/api/webhooks/1/secret' } as Record<
    string,
    string
  >,
  sent: [] as string[],
  // consume_rate_limit answers with the wait in ms: 0 means go ahead.
  wait: 0,
}))
vi.mock('$env/dynamic/private', () => ({ env: h.env }))
vi.mock('@vercel/functions', () => ({ waitUntil: () => {} }))
vi.mock('$lib/supabase/admin', () => ({
  supabaseAdmin: { rpc: async () => ({ data: h.wait, error: null }) },
}))
vi.mock('$lib/server/discord/webhook', async (original) => ({
  ...(await original<typeof import('$lib/server/discord/webhook')>()),
  executeWebhook: vi.fn(async (_url, payload) => {
    h.sent.push(payload.embeds[0].description)
    // A failing webhook logs an error of its own.
    console.error('Discord webhook POST failed:', new Error('offline'))
    return null
  }),
}))

import {
  __resetAlerts,
  alertKey,
  claimAlert,
  describeError,
  installErrorAlerts,
} from './error-alerts'

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('describeError', () => {
  it('keeps the label and message, and drops rows, links and emails', () => {
    expect(
      describeError([
        'Failed to load:',
        { message: 'no a@b.com at https://x.test/secret', details: 'private row' },
        { profile: 'private' },
      ])
    ).toBe('Failed to load: no [email] at [link]')
  })
})

describe('claimAlert', () => {
  beforeEach(__resetAlerts)

  it('mutes the same error for an hour, whatever id it names', () => {
    const key = (id: string) => alertKey(`Failed for ${id} after 12 tries`)
    const a = key('7b292e04-6d76-4663-b651-6e734c093e4e')
    expect(a).toBe(key('f6500391-c86f-422c-812a-14817db9f4b1'))
    expect([claimAlert(a, 0), claimAlert(a, 3_599_999), claimAlert(a, 3_600_000)]).toEqual([
      true,
      false,
      true,
    ])
  })

  it('stops after 20 different errors in an hour', () => {
    const letters = [...'abcdefghijklmnopqrstuvwxyz']
    expect(letters.filter((l) => claimAlert(l, 0))).toHaveLength(20)
  })
})

describe('installErrorAlerts', () => {
  const original = console.error
  const logged = vi.fn()
  beforeEach(() => {
    __resetAlerts()
    console.error = logged
  })
  afterEach(() => {
    console.error = original
  })

  it('still logs, alerts once per error, and does not loop when the alert itself fails', async () => {
    installErrorAlerts()
    console.error('Failed to load matches:', new Error('timeout'))
    console.error('Failed to load matches:', new Error('timeout'))
    await settle()
    await settle()

    expect(logged).toHaveBeenCalledWith('Failed to load matches:', expect.any(Error))
    expect(h.sent).toEqual([
      '```\nFailed to load matches: timeout\n```',
      '```\nDiscord webhook POST failed: offline\n```',
    ])
  })
})
