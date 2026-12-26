import { onMount, untrack } from 'svelte'
import { refreshAll } from '$app/navigation'
import type { VetoCommand, VetoState } from '#lib/matches/veto.ts'
import { getRealtimeClient } from '#lib/supabase/realtime.ts'
import type { VetoTransport } from './vetoPresentation'

export function createVetoSession(
  readInitial: () => VetoState | null,
  readTransport: () => VetoTransport,
  onChange: (previous: VetoState | null, next: VetoState, fromPage: boolean) => void
) {
  let state = $state.raw(readInitial())
  let busy = $state(false)
  let problem = $state<string | null>(null)
  let latestRefetch = 0

  function apply(next: VetoState, fromPage = false) {
    if (state && next.revision <= state.revision) return
    const previous = state
    state = next
    onChange(previous, next, fromPage)
  }

  $effect(() => {
    const next = readInitial()
    if (next) untrack(() => apply(next, true))
  })

  async function refetch() {
    const request = ++latestRefetch
    try {
      const res = await fetch(readTransport().url)
      if (res.ok) {
        const next: VetoState = await res.json()
        if (request === latestRefetch) apply(next)
      } else if (request === latestRefetch && res.status === 404) {
        await refreshAll()
      }
    } catch {
      // The next broadcast or a tab switch tries again.
    }
  }

  async function send(command: VetoCommand) {
    if (busy) return false
    latestRefetch++
    busy = true
    problem = null
    try {
      const { url, headers } = readTransport()
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(command),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        problem =
          data.message ?? 'That step did not go through. Review the current turn and try again.'
        await refetch()
        return false
      }
      apply(data)
      return true
    } catch {
      problem = "Couldn't reach the server. Try again."
      return false
    } finally {
      busy = false
    }
  }

  onMount(() => {
    const { channel: name } = readTransport()
    const realtime = name ? getRealtimeClient() : null
    const channel = realtime
      ? realtime
          .channel(name!)
          .on('broadcast', { event: 'change' }, () => refetch())
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') void refetch()
          })
      : null
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetch()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (channel) realtime?.removeChannel(channel)
    }
  })

  return {
    get state() {
      return state
    },
    get busy() {
      return busy
    },
    get problem() {
      return problem
    },
    set problem(message: string | null) {
      problem = message
    },
    send,
  }
}
