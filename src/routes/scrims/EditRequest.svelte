<!--
  Edit one of my open requests: window, maps, note and time crunch. Times are Central, like the
  rest of the board. Pending offers that no longer fit the new details are declined by the server.
-->
<script lang="ts">
  import { X } from '@lucide/svelte'
  import { centralInputValue, parseCentralDateTime } from '#lib/central-time.ts'
  import { MAX_MAPS } from '#lib/scrims/input.ts'
  import type { MapOption, ScrimRequest } from '#lib/scrims/rules.ts'
  import type { Board } from './board.svelte'

  let { b, mapOptions }: { b: Board; mapOptions: MapOption[] } = $props()

  let dialog = $state<HTMLDialogElement>()
  let request = $state.raw<ScrimRequest | null>(null)
  let start = $state('')
  let end = $state('')
  let mapCount = $state(1)
  let maps = $state<string[]>([])
  let note = $state('')
  let crunch = $state('')
  let error = $state('')

  // A request may name maps the current list lacks (an older pool); keep them choosable.
  const choices = $derived([
    ...mapOptions,
    ...(request?.maps ?? [])
      .filter((m) => !mapOptions.some((o) => o.name === m))
      .map((name) => ({ name, inPool: false })),
  ])
  const inPool = $derived(choices.filter((m) => m.inPool).map((m) => m.name))
  const outOfPool = $derived(choices.filter((m) => !m.inPool).map((m) => m.name))
  const pendingOffers = $derived(request?.offers.filter((o) => o.status === 'pending').length ?? 0)

  export function open(r: ScrimRequest) {
    request = r
    start = centralInputValue(r.window_start)
    end = centralInputValue(r.window_end)
    mapCount = r.map_count
    maps = [...r.maps]
    note = r.note
    crunch = r.time_crunch
    error = ''
    dialog?.showModal()
  }

  function toggle(name: string) {
    if (maps.includes(name)) maps = maps.filter((m) => m !== name)
    else maps = [...maps, name]
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!request) return
    const startAt = parseCentralDateTime(start)
    const endAt = parseCentralDateTime(end)
    if (!startAt || !endAt) return void (error = 'Pick a start and end time.')
    if (endAt <= startAt) return void (error = 'The window must end after it starts.')
    error = ''
    const ok = await b.edit(request.id, {
      start: startAt,
      end: endAt,
      map_count: mapCount,
      maps,
      note: note.trim(),
      time_crunch: crunch.trim(),
    })
    if (ok) dialog?.close()
    else error = b.board.error ?? 'Couldn’t save your changes.'
  }
</script>

<dialog
  bind:this={dialog}
  class="post-dialog edit-dialog"
  aria-labelledby="edit-request-title"
  onclose={() => (request = null)}
>
  {#if request}
    <form onsubmit={save}>
      <div class="head">
        <h2 id="edit-request-title">Edit request</h2>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          aria-label="Close"
          onclick={() => dialog?.close()}><X size={16} aria-hidden="true" /></button
        >
      </div>

      <div class="times">
        <label>
          <span>Start (CT)</span>
          <input type="datetime-local" step="900" bind:value={start} required />
        </label>
        <label>
          <span>End (CT)</span>
          <input type="datetime-local" step="900" bind:value={end} required />
        </label>
      </div>

      <label class="count">
        <span>Maps to play (1 hour each)</span>
        <select bind:value={mapCount}>
          {#each Array.from({ length: MAX_MAPS }, (_, i) => i + 1) as n (n)}
            <option value={n}>{n} {n === 1 ? 'map' : 'maps'}</option>
          {/each}
        </select>
      </label>

      <fieldset>
        <legend
          >Maps you’d play (none means any; pick more than the map count to offer choices)</legend
        >
        {#each [{ label: 'Season map pool', list: inPool }, { label: 'Not in the season pool', list: outOfPool }] as group (group.label)}
          {#if group.list.length}
            <p class={['group-label', { out: group.list === outOfPool }]}>{group.label}</p>
            <div class="chips">
              {#each group.list as name (name)}
                {const on = $derived(maps.includes(name))}
                {const out = $derived(group.list === outOfPool)}
                <button
                  type="button"
                  class={['chip', { 'off-pool': out }]}
                  aria-pressed={on}
                  title={out ? 'Not in the current season map pool' : undefined}
                  onclick={() => toggle(name)}
                  >{name}{#if out}<span class="sr-only">
                      (not in the current season map pool)</span
                    >{/if}</button
                >
              {/each}
            </div>
          {/if}
        {/each}
      </fieldset>

      <label>
        <span>Note</span>
        <textarea rows="2" maxlength="500" bind:value={note}></textarea>
      </label>
      <label>
        <span>Time crunch (optional)</span>
        <input
          type="text"
          maxlength="200"
          placeholder="Need to leave by 9:30"
          bind:value={crunch}
        />
      </label>

      {#if pendingOffers}
        <p class="warn">
          {pendingOffers === 1
            ? 'Your pending offer is'
            : `Your ${pendingOffers} pending offers are`}
          kept if {pendingOffers === 1 ? 'it still fits' : 'they still fit'} the new window and map count;
          any that don’t are declined, and their senders are told on Discord.
        </p>
      {/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}

      <div class="actions">
        <button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button>
        <button type="submit" class="btn btn-primary" disabled={!!b.board.pending}
          >Save changes</button
        >
      </div>
    </form>
  {/if}
</dialog>

<style>
  .edit-dialog {
    width: min(32rem, calc(100vw - 1.5rem));
    max-height: calc(100dvh - 2rem);
    margin: auto;
    padding: 1.25rem;
    overflow-y: auto;
    border: 1px solid var(--scrim-border);
    border-radius: var(--scrim-radius);
    background: #1d1233;
    color: var(--text-muted);
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.6);
  }
  .edit-dialog::backdrop {
    background: rgb(6 5 12 / 70%);
    backdrop-filter: blur(3px);
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 0.875rem;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 700;
    color: var(--text);
  }
  label,
  fieldset {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    margin: 0;
    padding: 0;
    border: 0;
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--heading);
  }
  legend {
    margin-bottom: 0.375rem;
    padding: 0;
  }
  .times {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
    gap: 0.75rem;
  }
  input,
  select,
  textarea {
    width: 100%;
    color-scheme: dark;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
  }
  .chip {
    min-height: 2.25rem;
    padding: 0.25rem 0.75rem;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: var(--scrim-surface);
    color: var(--heading);
    font: inherit;
    font-size: 0.8125rem;
    cursor: pointer;
  }
  .chip[aria-pressed='true'] {
    border-color: var(--pick-border);
    background: var(--pick-bg);
    color: #fff;
  }
  .group-label {
    margin: 0.25rem 0 0;
    font-size: 0.6875rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--accent-text);
  }
  .group-label.out {
    color: var(--text-muted);
  }
  .chip.off-pool[aria-pressed='true'] {
    border-color: var(--gold);
    background: var(--gold-soft);
    color: var(--gold-text);
  }
  .chip.off-pool {
    border-style: dashed;
  }
  .chip.off-pool:not([aria-pressed='true']) {
    color: var(--text-muted);
  }
  .chip:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .warn {
    margin: 0;
    padding: 0.5rem 0.75rem;
    border-radius: 6px;
    background: var(--gold-soft);
    color: var(--gold-text);
    font-size: 0.8125rem;
  }
  .error {
    margin: 0;
    color: var(--bad-text);
    font-size: 0.8125rem;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  /* Phone keyboards zoom in on fields under 16px. */
  @media (pointer: coarse) {
    input,
    select,
    textarea {
      font-size: 1rem;
    }
  }
</style>
