import { Client, Events, GatewayIntentBits } from 'discord.js'
import type { DiscordConfig } from '#lib/server/discord-events/api.ts'

type Listener = (channel?: string) => void
const gateways = new Map<string, ReturnType<typeof connect>>()

function connect(token: string) {
  const client = new Client({ intents: [GatewayIntentBits.GuildMessages] })
  const listeners = new Set<Listener>()
  const notify = (channel?: string) => {
    for (const listener of listeners) listener(channel)
  }
  client.on(Events.Raw, ({ t, d }) => {
    if (['MESSAGE_CREATE', 'MESSAGE_UPDATE', 'MESSAGE_DELETE', 'MESSAGE_DELETE_BULK'].includes(t))
      notify(d.channel_id)
  })
  let connected = false
  client.on(Events.ShardReady, () => {
    if (connected) notify()
    connected = true
  })
  client.on(Events.ShardResume, () => notify())
  client.on(Events.Error, () => console.warn('Scrim chat gateway error'))
  let idle: ReturnType<typeof setTimeout> | undefined
  function destroy() {
    clearTimeout(idle)
    if (gateways.get(token)?.destroy === destroy) gateways.delete(token)
    void client.destroy()
  }
  const ready = client
    .login(token)
    .then(() => undefined)
    .catch(() => {
      destroy()
      throw new Error('Discord connection unavailable')
    })
  return {
    ready,
    destroy,
    subscribe(listener: Listener) {
      clearTimeout(idle)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (!listeners.size) idle = setTimeout(destroy, 60000)
      }
    },
  }
}

if (import.meta.hot)
  import.meta.hot.dispose(() => {
    for (const gateway of gateways.values()) gateway.destroy()
  })

// Only signal a change. The authenticated history endpoint rechecks access before returning text.
export function liveChat(config: DiscordConfig, id: string, signal: AbortSignal) {
  const gateway = gateways.get(config.token) ?? connect(config.token)
  gateways.set(config.token, gateway)
  const encoder = new TextEncoder()
  let stop: () => void
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const write = (value: string) => {
        if (!closed) controller.enqueue(encoder.encode(value + '\n\n'))
      }
      const unsubscribe = gateway.subscribe((channel) => {
        if (channel === id || !channel) write('data: changed')
      })
      const heartbeat = setInterval(() => write(': keepalive'), 20000)
      stop = () => {
        if (closed) return
        closed = true
        clearInterval(heartbeat)
        unsubscribe()
        signal.removeEventListener('abort', end)
      }
      function end() {
        if (closed) return
        stop()
        controller.close()
      }
      signal.addEventListener('abort', end, { once: true })
      write('retry: 3000')
      void gateway.ready.then(() => write('data: ready'), end)
      if (signal.aborted) end()
    },
    cancel() {
      stop()
    },
  })
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  })
}
