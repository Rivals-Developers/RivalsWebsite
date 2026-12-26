<!-- The window behind the help and stats buttons. -->
<script lang="ts">
  import { X } from '@lucide/svelte'
  import type { Snippet } from 'svelte'

  let { title, children }: { title: string; children: Snippet } = $props()
  const id = $props.id()
  let dialog = $state<HTMLDialogElement>()

  export function open() {
    if (!dialog?.open) dialog?.showModal()
  }
</script>

<!-- A click on the dialog itself is on the backdrop: the content fills the rest. Esc closes too. -->
<dialog
  bind:this={dialog}
  aria-labelledby={id}
  onclick={(e) => e.target === dialog && dialog.close()}
>
  <div class="content">
    <div class="top">
      <h2 {id}>{title}</h2>
      <button type="button" aria-label="Close" onclick={() => dialog?.close()}
        ><X size={22} /></button
      >
    </div>
    {@render children()}
  </div>
</dialog>

<style>
  dialog {
    width: min(27.5rem, calc(100vw - 1.5rem));
    max-height: calc(100dvh - 2rem);
    margin: auto;
    padding: 0;
    overscroll-behavior: contain;
    border: 1px solid rgb(255 255 255 / 14%);
    border-radius: 0.875rem;
    background: var(--background);
    box-shadow: 0 20px 56px rgb(0 0 0 / 55%);
    color: var(--text-muted);
    font: 500 1rem/1.45 var(--font-body);
  }
  dialog::backdrop {
    background: rgb(20 8 38 / 74%);
    backdrop-filter: blur(3px);
  }
  .content {
    padding: 0.75rem 1.25rem 1.375rem;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 0.25rem;
  }
  h2 {
    color: var(--title);
    font: 700 1.5rem/1.2 var(--font-display);
  }
  button {
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    margin-right: -0.625rem;
    border-radius: 0.5rem;
    color: var(--text);
    cursor: pointer;
    transition: background-color 150ms ease;
  }
  .content :global(h3) {
    margin: 1.25rem 0 0.5rem;
    color: var(--title);
    font: 600 1.0625rem/1.2 var(--font-display);
  }
  .content :global(a) {
    color: var(--accent-text);
    font-weight: 600;
  }
  @media (hover: hover) {
    button:hover {
      background: rgb(255 255 255 / 10%);
    }
    .content :global(a:hover) {
      text-decoration: underline;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    button:active {
      transform: scale(0.96);
    }
  }
</style>
