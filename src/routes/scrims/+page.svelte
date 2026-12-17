<!--
  Scrim finder: day-grouped request cards.
  Open requests are public; anyone signed in gets offer actions and a desk, as their team if they captain one.
  See docs/scrim-finder-design.md.
-->
<script lang="ts">
  import './scrims.css'
  import { untrack } from 'svelte'
  import { page } from '$app/state'
  import { createBoard } from './board.svelte'
  import PublicBoard from './PublicBoard.svelte'
  import ScrimBoard from './ScrimBoard.svelte'

  let { data } = $props()
  // Created once so drafts and focus survive reloads; server data replaces its state after each action.
  const b = untrack(() => data.board && createBoard(data.board))
  $effect(() => {
    if (b && data.board) b.sync(data.board)
  })

  const initialRequestId = $derived(page.url.searchParams.get('request'))

  let pageNow = $state(new Date())
  $effect(() => {
    if (b) return
    const t = setInterval(() => (pageNow = new Date()), 30_000)
    return () => clearInterval(t)
  })
</script>

<svelte:head>
  <title>Scrim finder</title>
</svelte:head>

<div class="scrim-page scrim-shell" class:scrim-shell-captain={!!b}>
  {#if b}
    <ScrimBoard {b} art={data.art} {initialRequestId} />
  {:else}
    <PublicBoard
      requests={data.publicRequests}
      art={data.art}
      signedIn={data.signedIn}
      now={pageNow}
      {initialRequestId}
    />
  {/if}
</div>

<style>
  :global(body:has(.scrim-shell)) {
    background: linear-gradient(145deg, #30204e, #171528 65%);
  }

  .scrim-shell {
    max-width: 1130px;
    width: 100%;
    margin: 0 auto;
    padding: 18px clamp(8px, 2vw, 24px) 48px;
    display: flex;
    font-family: var(--font-body);
    font-synthesis: none;
  }

  .scrim-shell-captain {
    max-width: 1420px;
  }

  /* Keep the floating bug-report pill small so it never covers a card's action. */
  :global(body:has(.scrim-shell) .bug-fab) {
    bottom: 0.65rem;
    right: 0.65rem;
    padding: 0.45rem;
  }
  :global(body:has(.scrim-shell) .bug-fab .bug-fab-label) {
    display: none;
  }
</style>
