import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { liveChat } from './live-chat'

const bot = vi.hoisted(() => ({ login: vi.fn(async () => 'ok'), destroy: vi.fn() }))
let client: EventEmitter
const setClient = (instance: EventEmitter) => {
  client = instance
}
vi.mock('discord.js', () => ({
  Client: class extends EventEmitter {
    constructor() {
      super()
      setClient(this)
    }
    login = bot.login
    destroy = bot.destroy
  },
  Events: { Raw: 'raw', ShardReady: 'ready', ShardResume: 'resume', Error: 'error' },
  GatewayIntentBits: { GuildMessages: 512 },
}))

it('shares a gateway, isolates thread changes and closes after the last reader leaves', async () => {
  vi.useFakeTimers()
  try {
    const subscribe = (id: string) =>
      liveChat({ token: 'test', guildId: 'guild' }, id, new AbortController().signal)
        .body!.pipeThrough(new TextDecoderStream())
        .getReader()
    const a = subscribe('a')
    const b = subscribe('b')
    expect(bot.login).toHaveBeenCalledTimes(1)
    for (const reader of [a, b]) {
      await reader.read()
      expect((await reader.read()).value).toContain('data: ready')
    }
    client.emit('raw', { t: 'MESSAGE_CREATE', d: { channel_id: 'b' } })
    expect((await b.read()).value).toBe('data: changed\n\n')
    client.emit('raw', { t: 'MESSAGE_CREATE', d: { channel_id: 'a', content: 'private' } })
    expect((await a.read()).value).toBe('data: changed\n\n')
    await vi.advanceTimersByTimeAsync(20000)
    expect((await b.read()).value).toContain(': keepalive')
    expect((await a.read()).value).toContain(': keepalive')
    await b.cancel()
    await a.cancel()
    await vi.advanceTimersByTimeAsync(61000)
    expect(bot.destroy).toHaveBeenCalledTimes(1)
  } finally {
    vi.useRealTimers()
  }
})
