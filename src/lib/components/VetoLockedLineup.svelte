<script lang="ts">
  import type { VetoActionRow } from '#lib/matches/veto.ts'
  import { SIDE_LABEL } from './vetoPresentation'

  let {
    actions,
    art,
    nameOf,
  }: {
    actions: VetoActionRow[]
    art: Record<string, string | null>
    nameOf: (teamId: string) => string | null
  } = $props()

  const lockedMaps = $derived(actions.filter(({ kind }) => kind === 'pick' || kind === 'decider'))
</script>

{#if lockedMaps.length}
  <ol class="vp-lineup" aria-label="Locked map lineup" role="list">
    {#each lockedMaps as entry, i (entry.map)}
      {const side = $derived(
        actions.find((action) => action.kind === 'side' && action.map === entry.map)
      )}
      <li class={['vp-lineup-map', { 'vp-lineup-decider': entry.kind === 'decider' }]}>
        {#if art[entry.map]}<img src={art[entry.map]} alt="" />{/if}
        <span class="vp-lineup-slot">
          Map {i + 1}{entry.kind === 'decider' ? ' · Decider' : ''}
        </span>
        <strong>{entry.map}</strong>
        {#if side?.side}
          <span>{nameOf(side.teamId)} starts on {SIDE_LABEL[side.side]}</span>
        {/if}
      </li>
    {/each}
  </ol>
{/if}

<style>
  .vp-lineup-slot {
    color: var(--text-muted);
    font-size: 0.8125rem;
  }

  .vp-lineup {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(12rem, 100%), 1fr));
    gap: 0.625rem;
    margin-bottom: 0.75rem;
    padding: 0;
    list-style: none;
  }
  .vp-lineup-map {
    position: relative;
    isolation: isolate;
    display: grid;
    align-content: center;
    gap: 0.25rem;
    min-height: 6rem;
    padding: 0.75rem 1rem;
    overflow: hidden;
    overflow-wrap: anywhere;
    border: 1px solid var(--vp-line-strong);
    border-radius: var(--vp-radius);
    background: var(--background);
    font-size: 0.875rem;
  }
  .vp-lineup-map img {
    position: absolute;
    inset: 0;
    z-index: -2;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .vp-lineup-map::before {
    position: absolute;
    inset: 0;
    z-index: -1;
    background: linear-gradient(90deg, var(--vp-scrim) 35%, var(--vp-scrim-mid));
    content: '';
  }
  /* Map names as the compare page's map tiles set them */
  .vp-lineup-map strong {
    color: var(--vp-ink);
    font-size: 1.25rem;
    font-weight: 800;
    letter-spacing: 0.04em;
    line-height: 1.1;
    text-transform: uppercase;
  }
  .vp-lineup-decider {
    border-color: var(--gold);
  }
  .vp-lineup-decider .vp-lineup-slot {
    color: var(--gold-text);
  }
</style>
