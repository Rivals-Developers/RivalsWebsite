<script lang="ts">
  import { tick } from 'svelte'
  import { resolve } from '$app/paths'
  let { offerId, team }: { offerId: string; team: string } = $props()
  let dialog: HTMLDialogElement
  let log: HTMLDivElement
  let messages = $state<
    { id: string; author: string; source: string; text: string; time: string }[]
  >([])
  let draft = $state('')
  let url = $state('')
  let issue = $state('')
  let failure = $state('')
  let sending = $state(false)
  let open = $state(false)
  let version = 0
  let reading = false
  let queued = false
  let stream: { close(): void } | undefined
  let etag = ''
  let paused = $state(false)
  let stopped = false
  let lastActivity = 0
  let backoff = 3000
  let pollMs = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  function reconnect() {
    stream?.close()
    stream = undefined
    clearTimeout(retry)
    if (open && !stopped) retry = setTimeout(refresh, backoff)
    backoff = Math.min(30000, backoff * 2)
  }
  const endpoint = $derived(resolve('/scrims/chat/[offer]', { offer: offerId }))
  async function refresh() {
    if (!open || document.hidden || stopped) return
    if (!stream && Date.now() - lastActivity >= 60_000) {
      paused = true
      return
    }
    if (reading || sending) {
      queued = true
      return
    }
    clearTimeout(retry)
    queued = false
    reading = true
    const current = ++version
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store',
        headers: etag ? { 'If-None-Match': etag } : {},
      })
      if (current !== version) return
      if (response.status === 304) {
        issue = ''
        backoff = 3000
        if (pollMs) retry = setTimeout(refresh, pollMs)
        return
      }
      const data = await response.json()
      if (current !== version) return
      if (!response.ok) {
        issue = data.message || 'Chat unavailable.'
        if ([401, 403, 404, 410].includes(response.status)) {
          stream?.close()
          stream = undefined
          stopped = true
          messages = []
          url = ''
        } else reconnect()
        return
      }
      backoff = 3000
      pollMs = data.pollMs ?? 0
      if (pollMs) {
        etag = response.headers.get('etag') ?? ''
        retry = setTimeout(refresh, pollMs)
      } else if (!stream) {
        const source = new EventSource(endpoint + '?live')
        source.onmessage = () => void refresh()
        source.onerror = reconnect
        stream = source
      }
      const bottom = log.scrollHeight - log.scrollTop - log.clientHeight < 50
      messages = data.messages
      url = data.url
      issue = ''
      await tick()
      if (bottom) log.scrollTop = log.scrollHeight
    } catch {
      if (current === version) {
        issue = 'Couldn’t sync with Discord. Retrying…'
        reconnect()
      }
    } finally {
      if (current === version) {
        reading = false
        if (queued) void refresh()
      }
    }
  }
  $effect(() => {
    if (!open) return
    const activity = () => {
      lastActivity = Date.now()
    }
    const resume = () => {
      clearTimeout(retry)
      if (document.hidden) return
      activity()
      paused = false
      void refresh()
    }
    dialog.addEventListener('keydown', activity)
    dialog.addEventListener('pointerdown', activity)
    queueMicrotask(resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(retry)
      stream?.close()
      stream = undefined
      dialog.removeEventListener('keydown', activity)
      dialog.removeEventListener('pointerdown', activity)
      paused = stopped = queued = false
      etag = ''
      backoff = 3000
      document.removeEventListener('visibilitychange', resume)
      version++
      reading = false
    }
  })
  function resumeIfPaused() {
    lastActivity = Date.now()
    if (!paused) return
    paused = false
    void refresh()
  }
  async function send(event: SubmitEvent) {
    event.preventDefault()
    if (sending || !draft.trim()) return
    version++
    reading = false
    clearTimeout(retry)
    lastActivity = Date.now()
    paused = false
    etag = ''
    sending = true
    const body = draft.trim()
    void tick().then(() => {
      log.scrollTop = log.scrollHeight
    })
    failure = ''
    try {
      const response = await fetch(endpoint, { method: 'POST', body })
      if (!response.ok) throw new Error()
      const { message } = await response.json()
      draft = ''
      if (!open) return
      messages = [...messages, message]
      sending = false
      await tick()
      log.scrollTop = log.scrollHeight
    } catch {
      failure = 'Couldn’t confirm delivery. Check the thread before retrying.'
    } finally {
      sending = false
      void refresh()
    }
  }
</script>

<button
  type="button"
  class="btn btn-sm btn-ghost"
  onclick={() => {
    dialog.showModal()
    open = true
  }}>Chat<span class="sr-only"> with {team}</span></button
>
<dialog
  bind:this={dialog}
  aria-label="Private chat with {team}"
  onclose={() => {
    open = false
    messages = []
    url = ''
    issue = ''
  }}
>
  <header>
    <div><strong>{team}</strong><small>Private scrim chat · Discord</small></div>
    <button class="btn btn-sm btn-ghost" type="button" onclick={() => dialog.close()}>Close</button>
  </header>
  <div class="messages" role="log" aria-label="Messages" bind:this={log}>
    {#each messages as m (m.id)}
      <article>
        <b>{m.author}</b>
        <small
          >{m.source} · {new Date(m.time).toLocaleString([], {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })}</small
        >
        <p>{m.text}</p>
      </article>
    {:else}{#if !issue && !sending}
        <p>
          {url
            ? 'No messages yet. Start the conversation here or in Discord.'
            : 'Connecting to Discord…'}
        </p>
      {/if}{/each}
    {#if sending}<article>
        <b>You</b> <small>Sending…</small>
        <p>{draft.trim()}</p>
      </article>{/if}
  </div>
  {#if issue}<p role="status">{issue}</p>{/if}
  {#if failure}<p role="alert">{failure}</p>{/if}
  {#if paused}
    <div class="pause-notice">
      <div role="status">
        <strong>Updates paused after 1 minute of inactivity</strong>
        <p>Start typing or tap Resume to see new messages.</p>
      </div>
      <button type="button" class="btn btn-sm" onclick={resumeIfPaused}>Resume</button>
    </div>
  {/if}
  <form onsubmit={send}>
    <input
      aria-label="Message"
      placeholder="Message the private thread"
      maxlength="1500"
      oninput={resumeIfPaused}
      bind:value={draft}
      disabled={sending}
    />
    <button class="btn btn-sm btn-primary" disabled={!url || !!issue || sending || !draft.trim()}
      >{sending ? 'Sending…' : 'Send'}</button
    >
  </form>
  {#if url}
    <a href={url} target="_blank" rel="noopener noreferrer">Open in Discord ↗</a>
  {/if}
</dialog>

<style>
  dialog {
    margin: auto;
    width: min(480px, 94vw);
    background: var(--scrim-surface-raised);
    color: white;
    border: 1px solid var(--line);
    border-radius: var(--surface-radius);
    padding: 18px;
    text-align: left;
    white-space: normal;
    font-size: var(--fs-lead);
  }
  dialog::backdrop {
    background: #0e0a20b8;
  }
  header,
  form {
    display: flex;
    gap: var(--sp-sm);
    align-items: center;
    justify-content: space-between;
  }
  header small {
    display: block;
  }
  small {
    font-size: var(--fs-label);
    color: var(--text-muted);
  }
  .pause-notice {
    display: flex;
    align-items: center;
    gap: var(--sp-md);
    justify-content: space-between;
    border: 1px solid var(--gold);
    border-radius: var(--r-lg);
    padding: 12px;
    margin-bottom: 12px;
    background: var(--gold-soft);
    color: var(--gold-text);
    font-size: var(--fs-body);
    line-height: 1.4;
  }
  .pause-notice p {
    margin: 4px 0 0;
    color: var(--heading);
  }
  .pause-notice button {
    border: 1px solid var(--gold);
    background: var(--gold-soft);
    color: var(--gold-text);
  }
  .messages {
    height: min(42dvh, 360px);
    overflow: auto;
    background: var(--scrim-surface-deep);
    padding: 14px;
    margin: 14px 0;
    border-radius: var(--r-lg);
    overflow-wrap: anywhere;
  }
  article + article {
    margin-top: 16px;
  }
  b,
  a {
    color: var(--teal);
  }
  dialog p {
    white-space: pre-wrap;
    margin: 4px 0 10px;
    line-height: 1.45;
  }
  input {
    min-width: 0;
    flex: 1;
    background: var(--scrim-surface-deep);
    border: 1px solid var(--line-strong);
    color: white;
    border-radius: var(--r-md);
    padding: 10px;
  }
  a {
    display: inline-block;
    margin-top: 12px;
    font-size: var(--fs-small);
  }
</style>
