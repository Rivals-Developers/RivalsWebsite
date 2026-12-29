<script lang="ts">
  import { onMount } from 'svelte'
  import { ChevronDown } from '@lucide/svelte'
  import { teamAbbreviation, type VetoTimelineStep } from './vetoPresentation'

  let {
    steps,
    currentOrder,
  }: {
    steps: VetoTimelineStep[]
    currentOrder: number
  } = $props()
  const pendingLabels = { ban: 'Ban map', pick: 'Pick map', decider: 'Last map left is played' }
  const phases = $derived.by(() => {
    const groups: { title: string; start: number; turns: VetoTimelineStep[] }[] = []
    let mapSlot = 0
    for (const [order, step] of steps.entries()) {
      if (step.kind === 'pick' || step.kind === 'decider') {
        mapSlot++
        const label = step.kind === 'decider' ? 'Decider' : `Map ${mapSlot}`
        groups.push({ title: step.map ? `${label} · ${step.map}` : label, start: order, turns: [] })
      } else if (step.kind === 'ban' && steps[order - 1]?.kind !== 'ban') {
        groups.push({ title: order === 0 ? 'Opening bans' : 'Final bans', start: order, turns: [] })
      }
      groups[groups.length - 1].turns.push(step)
    }
    return groups
  })
  // Open beside the board on wide screens; on phones the action bar and board come first.
  // matchMedia is browser-only, so this runs in onMount rather than $derived on the server.
  let open = $state(true)
  onMount(() => {
    open = !matchMedia('(max-width: 38rem)').matches
  })
</script>

<details class="vp-order" bind:open>
  <summary>
    <ChevronDown class="vp-order-chevron" size={16} aria-hidden="true" />
    <h3>Veto order</h3>
    {#if currentOrder >= 0}<span class="vp-order-step"
        >Step {currentOrder + 1} of {steps.length}</span
      >{/if}
  </summary>
  <div class="vp-phases">
    {#each phases as phase (phase.start)}
      <div class="vp-phase">
        <h4>{phase.title}</h4>
        <ol aria-label={phase.title} start={phase.start + 1} role="list">
          {#each phase.turns as st, index (index)}
            {const order = $derived(phase.start + index)}
            {const isNow = $derived(currentOrder === order)}
            <li
              class={[
                'vp-step',
                {
                  'vp-step-done': !!st.result,
                  'vp-step-ban': st.kind === 'ban',
                  'vp-step-now': isNow,
                },
              ]}
              aria-current={isNow ? 'step' : undefined}
              style:--team="var(--vp-t{st.teamIndex})"
            >
              <span class="vp-step-n"><span class="vp-sr">Step </span>{order + 1}</span>
              <span class="vp-step-body">
                {#if isNow}<strong class="vp-now-label">Now</strong>{/if}
                <span class="vp-step-what">
                  {st.result ??
                    (st.kind === 'side'
                      ? `Side for ${phase.turns[0].map ?? phase.title.toLowerCase()}`
                      : pendingLabels[st.kind])}
                </span>
                {#if st.name}
                  <span class="vp-step-team vp-team-mark" aria-hidden="true">
                    {#if st.logo && st.result && (st.kind === 'ban' || st.kind === 'pick')}
                      <img src={st.logo} alt="" />
                    {/if}
                    <span>{teamAbbreviation(st.name, st.tag)}</span>
                  </span>
                  <span class="vp-sr">{st.name}</span>
                {/if}
                {#if st.admin}<span class="vp-step-team">Set by admin</span>{/if}
              </span>
            </li>
          {/each}
        </ol>
      </div>
    {/each}
  </div>
</details>

<style>
  .vp-order {
    margin-top: 0.75rem;
    color: var(--text-muted);
    font-size: var(--fs-body);
  }
  summary {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-2xs) var(--sp-md);
    min-height: 2.75rem;
    padding-block: 0.5rem;
    cursor: pointer;
  }
  summary::-webkit-details-marker {
    display: none;
  }
  summary :global(.vp-order-chevron) {
    align-self: center;
    color: var(--vp-ink);
    transition: rotate 150ms ease;
  }
  details:not([open]) summary :global(.vp-order-chevron) {
    rotate: -90deg;
  }
  summary:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
  h3 {
    display: inline;
    margin: 0;
    font-size: inherit;
    font-weight: 600;
  }
  .vp-phases {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-lg) var(--sp-md);
  }
  .vp-phase {
    flex: 1 1 9.5rem;
    min-width: 0;
    border-top: 1px solid var(--vp-line-strong);
  }
  h4 {
    margin: 0;
    padding: 0.5rem 0.375rem;
    overflow-wrap: anywhere;
    color: var(--vp-ink);
    font-size: var(--fs-body);
    font-weight: 600;
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .vp-step {
    position: relative;
    display: flex;
    align-items: baseline;
    gap: var(--sp-sm);
    padding: 0.4rem 0.5rem;
    font-size: var(--fs-small);
    line-height: 1.3;
  }
  .vp-step-n {
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .vp-step-body {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-3xs) var(--sp-xs);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .vp-step-what {
    color: var(--vp-ink);
    font-weight: 600;
  }
  .vp-step-team {
    color: var(--team);
  }
  .vp-step-done .vp-step-what {
    color: var(--text-muted);
    font-weight: 600;
  }
  .vp-step-ban.vp-step-done .vp-step-what {
    text-decoration: line-through;
  }
  .vp-step-now {
    outline: 1px solid var(--team);
    outline-offset: -1px;
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--team) 14%, var(--background));
  }
  .vp-now-label {
    color: var(--vp-ink);
    font-weight: 700;
  }
</style>
