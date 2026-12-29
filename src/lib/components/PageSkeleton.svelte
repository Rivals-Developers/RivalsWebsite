<script lang="ts">
  let { routeId }: { routeId: string | null } = $props()

  const SHAPES: Record<string, 'list' | 'match' | 'profile' | 'table'> = {
    '/matches': 'list',
    '/scrims': 'list',
    '/subs': 'list',
    '/matches/[id]': 'match',
    '/players/[id]': 'profile',
    '/teams/[id]': 'profile',
    '/stats': 'table',
    '/leaderboard': 'table',
    '/events': 'table',
  }
  const shape = $derived(SHAPES[routeId ?? ''] ?? 'plain')
</script>

{#snippet bone(width: string, height: string)}
  <span class="bone" style:width style:height></span>
{/snippet}

{#snippet heading()}
  <div class="stack">
    {@render bone('min(14rem, 60%)', '1.75rem')}
    {@render bone('min(20rem, 85%)', '0.875rem')}
  </div>
{/snippet}

{#snippet rows(count: number)}
  {#each { length: count }, i (i)}
    <div class="row">
      {@render bone('1.75rem', '1.75rem')}
      {@render bone(`${[9, 7, 8][i % 3]}rem`, '0.875rem')}
      <span class="row-numbers">
        {#each { length: 5 }, n (n)}{@render bone('2.25rem', '0.875rem')}{/each}
      </span>
    </div>
  {/each}
{/snippet}

<p class="sr-only" role="status">Loading page</p>
<div class="skeleton page-container" data-skeleton={shape} aria-hidden="true">
  <div class="body">
    {#if shape === 'list'}
      {@render heading()}
      <div class="bar">{@render bone('min(23.75rem, 100%)', '2.875rem')}</div>
      <div class="stack cards">
        {#each { length: 5 }, i (i)}
          <div class="sheet card">
            <span class="side"
              >{@render bone('2.75rem', '2.75rem')}{@render bone('min(5rem, 12vw)', '1rem')}</span
            >
            {@render bone('2.75rem', '1.5rem')}
            <span class="side side-end"
              >{@render bone('min(5rem, 12vw)', '1rem')}{@render bone('2.75rem', '2.75rem')}</span
            >
          </div>
        {/each}
      </div>
    {:else if shape === 'match'}
      <div class="sheet">
        <div class="score">
          <span class="side"
            >{@render bone('min(4.375rem, 14vw)', 'min(4.375rem, 14vw)')}{@render bone(
              'min(7rem, 12vw)',
              '1.5rem'
            )}</span
          >
          {@render bone('min(6rem, 18vw)', '3.5rem')}
          <span class="side side-end"
            >{@render bone('min(7rem, 12vw)', '1.5rem')}{@render bone(
              'min(4.375rem, 14vw)',
              'min(4.375rem, 14vw)'
            )}</span
          >
        </div>
        <div class="cells">
          {#each { length: 4 }, i (i)}
            <div class="cell">{@render bone('3rem', '0.625rem')}{@render bone('5rem', '1rem')}</div>
          {/each}
        </div>
        <div class="pair">
          {#each { length: 2 }, i (i)}<div>{@render rows(5)}</div>{/each}
        </div>
      </div>
    {:else if shape === 'profile'}
      <div class="sheet">
        <div class="hero">
          {@render bone('4.75rem', '4.75rem')}
          <div class="stack hero-text">
            {@render bone('min(12rem, 80%)', '1.875rem')}
            {@render bone('min(16rem, 100%)', '0.875rem')}
          </div>
        </div>
        <div class="cells">
          {#each { length: 4 }, i (i)}
            <div class="cell">
              {@render bone('3rem', '0.625rem')}{@render bone('4rem', '1.25rem')}
            </div>
          {/each}
        </div>
        {@render rows(8)}
      </div>
    {:else if shape === 'table'}
      <div class="sheet">
        <div class="hero">{@render heading()}</div>
        <div class="toolbar">
          {@render bone('min(21rem, 60%)', '2.25rem')}
          {@render bone('6rem', '2.25rem')}
        </div>
        {@render rows(12)}
      </div>
    {:else}
      {@render heading()}
      <div class="sheet block">
        {@render bone('40%', '1.25rem')}
        {#each ['95%', '88%', '92%', '60%'] as width (width)}{@render bone(
            width,
            '0.875rem'
          )}{/each}
      </div>
      <div class="sheet block">
        {@render bone('30%', '1.25rem')}
        {#each ['90%', '94%', '50%'] as width (width)}{@render bone(width, '0.875rem')}{/each}
      </div>
    {/if}
  </div>
</div>

<style>
  /* Pinned under the header, over the hidden page, so the scroll position never moves. */
  .skeleton {
    position: fixed;
    inset: 3.5rem 0 0;
    z-index: 45;
    overflow: hidden;
    animation: skeleton-in 150ms ease-out;
  }

  /* Widths follow the real pages, so little moves when the content arrives. */
  .body {
    width: 100%;
    max-width: 80rem;
    padding-block: 1.5rem;
  }

  [data-skeleton='match'] .body {
    max-width: 71rem;
  }

  [data-skeleton='profile'] .body {
    max-width: 66rem;
  }

  [data-skeleton='table'] .body {
    max-width: 90rem;
  }

  .bone {
    display: block;
    flex-shrink: 0;
    border-radius: var(--r-md);
    background: rgba(255, 255, 255, 0.09);
    animation: skeleton-pulse 1.6s ease-in-out infinite;
  }

  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--sp-sm);
    width: 100%;
  }

  .bar {
    margin-block: 1.25rem 1rem;
  }

  .side,
  .hero,
  .toolbar,
  .row,
  .row-numbers {
    display: flex;
    align-items: center;
    gap: var(--sp-md);
  }

  .side-end {
    justify-content: flex-end;
  }

  .card,
  .score {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
    align-items: center;
    gap: var(--sp-lg);
    padding: 1.875rem 1.25rem;
  }

  .hero {
    padding: 1.5rem;
  }

  .hero-text {
    flex: 1;
    min-width: 0;
  }

  .toolbar {
    justify-content: space-between;
    padding: 0.75rem 1.5rem;
    border-top: 1px solid var(--surface-border);
  }

  .cells {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    border-block: 1px solid var(--surface-border);
  }

  .cell {
    display: flex;
    flex-direction: column;
    gap: var(--sp-sm);
    padding: 1rem 1.5rem;
  }

  .pair {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }

  .row {
    padding: 0.5rem 1.5rem;
    border-top: 1px solid rgba(255, 255, 255, 0.05);
  }

  .row-numbers {
    margin-left: auto;
    gap: var(--sp-lg);
  }

  .block {
    display: flex;
    flex-direction: column;
    gap: var(--sp-md);
    margin-top: 1.25rem;
    padding: 1.5rem;
  }

  @media (max-width: 900px) {
    .cells {
      grid-template-columns: 1fr 1fr;
    }

    .pair {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 640px) {
    .card,
    .score {
      gap: var(--sp-sm);
      padding: 1.25rem 1rem;
    }

    .row,
    .toolbar {
      padding-inline: 1rem;
    }

    .row-numbers > .bone:nth-child(n + 3) {
      display: none;
    }
  }

  @keyframes skeleton-in {
    from {
      opacity: 0;
    }
  }

  @keyframes skeleton-pulse {
    50% {
      opacity: 0.45;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .skeleton,
    .bone {
      animation: none;
    }
  }
</style>
