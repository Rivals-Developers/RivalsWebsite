<!--
  Admin corrections once a run is open: undo the last step, or reset the veto
  to the ready check (armed by a first click).
-->
<script lang="ts">
  import { Undo2, RotateCcw } from '@lucide/svelte'

  let {
    label,
    undoLabel,
    canUndo,
    resetLabels,
    busy,
    revision,
    correct,
  }: {
    /** Heading for the group; none in the demo. */
    label: string | null
    undoLabel: string
    canUndo: boolean
    /** The reset button's text before and after the first click. */
    resetLabels: [string, string]
    busy: boolean
    /** Any new state disarms the reset. */
    revision: number
    correct: (op: 'undo' | 'reset') => void
  } = $props()

  let resetArmed = $state(false)
  let resetButton = $state<HTMLButtonElement>()
  $effect(() => {
    void revision
    resetArmed = false
  })
</script>

<div class="vp-admin">
  {#if label}<span class="vp-admin-label">{label}</span>{/if}
  <button
    type="button"
    class="vp-btn"
    onclick={() => correct('undo')}
    disabled={!canUndo}
    aria-disabled={busy || undefined}
  >
    <Undo2 size={14} aria-hidden="true" />
    {undoLabel}
  </button>
  <button
    type="button"
    class="vp-btn vp-btn-danger"
    bind:this={resetButton}
    aria-describedby={resetArmed ? 'vp-restart-prompt' : undefined}
    aria-disabled={busy || undefined}
    onkeydown={(event) => {
      if (event.key === 'Enter' && event.repeat) event.preventDefault()
    }}
    onclick={(event) => {
      if (busy || event.detail > 1) return
      resetArmed = !resetArmed
      if (!resetArmed) correct('reset')
    }}
  >
    <RotateCcw size={14} aria-hidden="true" />
    {resetLabels[resetArmed ? 1 : 0]}
  </button>
  {#if resetArmed}
    <button
      type="button"
      class="vp-btn"
      onclick={() => {
        resetArmed = false
        resetButton?.focus()
      }}>Cancel</button
    >
    <p id="vp-restart-prompt">Clear all picks, bans, and side choices?</p>
  {/if}
</div>

<style>
</style>
