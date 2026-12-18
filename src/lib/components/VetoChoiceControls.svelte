<script lang="ts" module>
  import type { VetoChoice } from '$lib/matches/veto'

  export type VetoVersion = { revision: number; runId: string }
  export type VetoPending = VetoVersion & { choice: VetoChoice }
</script>

<script lang="ts">
  import { tick } from 'svelte'
  import { Shield, Swords } from 'lucide-svelte'
  import type { VetoActionRow, VetoSide, vetoView } from '$lib/matches/veto'
  import { SIDE_LABEL } from './vetoPresentation'

  let {
    v,
    busy,
    isAdmin,
    canAct,
    sideMap,
    teamIndex,
    disposition,
    focusMap,
    focusChosen,
    version,
    pending = $bindable(),
    problem,
    clearChoice,
    onConfirm,
  }: {
    v: ReturnType<typeof vetoView> | null
    busy: boolean
    isAdmin: boolean
    canAct: boolean
    sideMap: string | null
    teamIndex: number
    disposition: VetoActionRow | undefined
    focusMap: string
    focusChosen: boolean
    version: VetoVersion | null
    pending: VetoPending | null
    problem: string | null
    clearChoice: () => void
    onConfirm: (
      command: VetoPending,
      origin: HTMLButtonElement | undefined,
      keyboard: boolean
    ) => Promise<void>
  } = $props()
  const selectedMap = $derived(pending && 'map' in pending.choice ? pending.choice.map : null)
  const pendingSide = $derived(pending && 'side' in pending.choice ? pending.choice.side : null)
  let confirmEl = $state<HTMLButtonElement>()
  let scoutSelectEl = $state<HTMLButtonElement>()
  let sideButtons = $state<Partial<Record<VetoSide, HTMLButtonElement>>>({})

  export function confirmButton() {
    return selectedMap ? scoutSelectEl : confirmEl
  }

  export function mapActionButton() {
    return scoutSelectEl
  }

  export function firstSideButton() {
    return sideButtons.Attacker
  }

  async function choose(choice: VetoChoice) {
    if (!canAct || busy || !version) return
    clearChoice()
    pending = { ...version, choice }
    await tick()
    confirmButton()?.focus()
  }

  async function cancelChoice() {
    if (!pending || busy) return
    const { choice } = pending
    clearChoice()
    await tick()
    const button = 'side' in choice ? sideButtons[choice.side] : scoutSelectEl
    button?.focus()
  }

  function cancelOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || busy) return
    event.preventDefault()
    void cancelChoice()
  }

  function confirm(event: MouseEvent) {
    if (!pending || busy) return
    return onConfirm(pending, confirmButton(), event.detail === 0)
  }
</script>

{#snippet cancelVetoChoice()}
  <button
    type="button"
    class="vp-btn"
    aria-disabled={busy || undefined}
    onkeydown={cancelOnEscape}
    onclick={cancelChoice}>Cancel</button
  >
{/snippet}

{#if canAct && v?.current}
  {@const verb = { ban: 'Ban', pick: 'Pick', side: 'Side', decider: 'Decider' }[v.current.kind]}
  <section class="vp-actions" aria-label="Your choice" style:--team="var(--vp-t{teamIndex})">
    {#if sideMap}
      <div class="vp-actions-row vp-actions-side" role="group" aria-label="Starting side">
        {#snippet sideChoice(side: VetoSide)}
          {#if pendingSide === side}
            <button
              type="button"
              class="vp-btn vp-btn-primary"
              bind:this={confirmEl}
              data-scout-confirm
              aria-disabled={busy || undefined}
              aria-describedby={isAdmin ? undefined : 'vp-scout-confirm-note'}
              onkeydown={cancelOnEscape}
              onclick={confirm}
            >
              {busy ? 'Saving…' : `Start on ${SIDE_LABEL[side]}`}
            </button>
          {:else if pendingSide}
            {@render cancelVetoChoice()}
          {:else}
            <button
              type="button"
              class="vp-btn"
              bind:this={sideButtons[side]}
              onclick={() => choose({ side })}
            >
              {#if side === 'Attacker'}<Swords size={15} aria-hidden="true" />
              {:else}<Shield size={15} aria-hidden="true" />{/if}
              {SIDE_LABEL[side]}
            </button>
          {/if}
        {/snippet}
        {@render sideChoice('Attacker')}
        {@render sideChoice('Defender')}
      </div>
    {:else if disposition}
      <p>
        {#if disposition.kind === 'pick'}
          {@const slot = v.actions.filter(
            (action) => action.kind === 'pick' && action.order <= disposition.order
          ).length}
          Picked for map {slot}.
        {:else if disposition.kind === 'ban'}
          Banned.
        {:else}
          Decider.
        {/if}
      </p>
    {:else}
      <div class="vp-actions-row">
        <button
          type="button"
          class="vp-btn vp-btn-primary vp-actions-primary"
          class:vp-actions-armed={selectedMap}
          bind:this={scoutSelectEl}
          aria-disabled={busy || (!selectedMap && !focusChosen) || undefined}
          aria-describedby={selectedMap && !isAdmin ? 'vp-scout-confirm-note' : undefined}
          onkeydown={(event) => {
            if (event.key === 'Enter' && event.repeat) event.preventDefault()
            cancelOnEscape(event)
          }}
          onclick={(event) => {
            if (busy) return
            if (selectedMap) confirm(event)
            else if (!focusChosen) return
            else choose({ map: focusMap })
          }}
        >
          {busy
            ? 'Saving…'
            : selectedMap
              ? `Confirm ${selectedMap} ${v.current?.kind === 'ban' ? 'ban' : 'pick'}`
              : focusChosen
                ? `${verb} ${focusMap}`
                : `Choose a map to ${verb.toLowerCase()}`}
        </button>
        {#if selectedMap}
          {@render cancelVetoChoice()}
        {/if}
      </div>
    {/if}
    {#if !isAdmin && (sideMap ? pendingSide : !disposition && selectedMap)}
      <p id="vp-scout-confirm-note" class="vp-actions-warn">Only an admin can undo this.</p>
    {/if}
    {#if pending && problem}<p class="vp-actions-error" role="alert">
        {problem}
      </p>{/if}
  </section>
{/if}

<style>
  @import './vetoControls.css';
  /*
   * Sticky inside the panel's scroll area (the sheet body) so the action stays
   * at the bottom of the viewport while the map strip scrolls underneath.
   * Opaque: the map art scrolls under it; the shadow is what separates them.
   */
  .vp-actions {
    position: sticky;
    bottom: 0.5rem;
    z-index: 2;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem 1rem;
    margin-top: 0.75rem;
    padding: 0.625rem 0.75rem;
    border: 1px solid var(--vp-line);
    border-radius: var(--vp-radius);
    background: color-mix(in srgb, var(--team) 12%, var(--background));
    box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.45);
  }
  /* phone: pin the action to the thumb zone instead of leaving it mid-page */
  @media (max-width: 640px) {
    .vp-actions {
      position: fixed;
      inset: auto 0.5rem calc(0.5rem + env(safe-area-inset-bottom)) 0.5rem;
      z-index: 50;
      margin: 0;
    }
    /* room for the bar below the page end, and keep the bug button above it */
    :global(body:has(.vp-actions)) {
      padding-bottom: 7rem;
    }
    :global(body:has(.vp-actions) .bug-fab) {
      bottom: calc(6rem + env(safe-area-inset-bottom));
    }
  }
  .vp-actions p {
    color: var(--text-muted);
    font-size: 0.8125rem;
  }
  .vp-actions > p {
    flex: 1 1 16rem;
    margin: 0;
  }
  .vp-actions .vp-actions-error {
    color: var(--bad-text);
  }
  .vp-actions-primary {
    user-select: none;
  }
  .vp-actions-row {
    display: flex;
    flex: 1 1 100%;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .vp-actions-row button {
    flex: 1 1 auto;
    overflow-wrap: anywhere;
  }
  .vp-actions-side {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .vp-actions-side .vp-btn {
    min-height: 3rem;
    padding: 0.375rem;
    font-size: 0.875rem;
    line-height: 1.15;
  }
  .vp-actions-primary + button {
    flex-grow: 0;
  }
  .vp-actions .vp-btn-primary {
    min-height: 3rem;
    background: var(--team);
    color: var(--background);
    font-size: 1rem;
    font-weight: 700;
  }
  /* outline, not a dimmed fill: a faded fill reads as a broken live button */
  .vp-actions .vp-btn-primary[aria-disabled='true'] {
    background: var(--background);
    color: var(--heading);
    border-style: dashed;
    cursor: default;
  }
  .vp-actions .vp-actions-armed {
    outline: 2px solid var(--team);
    outline-offset: 3px;
  }
  .vp-actions .vp-btn-primary:hover:not([aria-disabled='true']) {
    background: color-mix(in srgb, var(--team) 85%, var(--text));
  }
  .vp-actions-warn {
    padding: 0.5rem 0.625rem;
    border: 1px solid var(--team);
    border-radius: var(--vp-radius);
    background: var(--background);
    color: var(--heading) !important;
    font-size: 0.875rem !important;
  }

  @keyframes arm-confirm {
    from {
      pointer-events: none;
    }
  }

  [data-scout-confirm] {
    animation: arm-confirm 320ms steps(1, end);
  }
</style>
