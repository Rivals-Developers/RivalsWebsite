<!--
  The demo's turn header: whose turn, what it asks for, and the veto order.
-->
<script lang="ts">
  import { teamAbbreviation, type VetoTeam, type VetoTimelineStep } from './vetoPresentation'

  let {
    now,
    opponent,
    steps,
    order,
    bestOf,
    owner,
    revealCrest,
    heading = $bindable(),
  }: {
    now: VetoTimelineStep
    opponent: VetoTeam | undefined
    steps: VetoTimelineStep[]
    /** The current step's index in `steps`. */
    order: number
    bestOf: number
    /** "Your turn · Name", "Waiting for Name", ... */
    owner: string
    revealCrest: boolean
    heading?: HTMLHeadingElement
  } = $props()
</script>

<div class="turn-rail" style:--team="var(--vp-t{now.teamIndex})">
  <div class="turn-plate" aria-hidden="true">
    {#key now.teamIndex}
      <span class={{ 'vp-now-crest-reveal': revealCrest }}>
        {#if now.logo}<img src={now.logo} alt="" />{:else}{teamAbbreviation(
            now.name,
            now.tag
          ).slice(0, 3)}{/if}
      </span>
    {/key}
  </div>
  <h2
    class="turn-call vp-focus-heading"
    bind:this={heading}
    tabindex="-1"
    aria-describedby="vp-turn-meta"
  >
    <span class="turn-owner">{owner}</span>
    <span>{now.action}</span>
  </h2>
  <div class="turn-details">
    <p class="turn-series">
      <b>Bo{bestOf}</b>
      {#if opponent}<span style:--opponent="var(--vp-t{1 - now.teamIndex})"
          >vs <strong>{opponent.name}</strong></span
        >{/if}
    </p>
    <p id="vp-turn-meta" class="turn-sr">
      Best of {bestOf} · Step {order + 1} of {steps.length}
    </p>
    <ol class="turn-sequence" aria-hidden="true">
      {#each steps as step, i (i)}
        <li
          class={{ current: i === order, past: i < order, side: step.kind === 'side' }}
          style:--slot="var(--vp-t{step.teamIndex})"
        >
          {step.kind[0].toUpperCase()}
        </li>
      {/each}
    </ol>
  </div>
</div>

<style>
  .turn-rail {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) minmax(10rem, auto);
    align-items: center;
    gap: clamp(1rem, 2.5cqi, 2rem);
    padding-block: 0.25rem 1.3rem;
  }
  .turn-plate {
    display: grid;
    place-items: center;
    width: clamp(4.25rem, 8cqi, 6.25rem);
    aspect-ratio: 1;
    padding: 0.4rem;
    box-sizing: border-box;
    color: var(--team);
    background: color-mix(in srgb, var(--team) 12%, var(--board));
    border-top: 3px solid var(--team);
    font: 700 1.5rem/1 var(--display);
  }
  .turn-plate span {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
  }
  .turn-plate img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .turn-call {
    display: grid;
    gap: 0.35rem;
    margin: 0;
    color: var(--vp-ink);
    font: 600 clamp(2rem, 4.1cqi, 3.65rem)/0.98 var(--display);
    letter-spacing: -0.04em;
    overflow-wrap: anywhere;
  }
  .turn-owner {
    color: var(--team);
    font: 650 0.85rem/1.35 var(--body);
    letter-spacing: 0.015em;
  }
  .turn-details {
    display: grid;
    gap: 0.5rem;
    max-width: 20rem;
    color: var(--mist);
    font: 450 0.78rem/1.4 var(--body);
  }
  .turn-details p {
    margin: 0;
  }
  .turn-series {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    overflow-wrap: anywhere;
  }
  .turn-series b {
    color: var(--vp-ink);
    font: 600 1.35rem/1 var(--display);
    letter-spacing: -0.03em;
  }
  .turn-series strong {
    color: var(--opponent);
    font-weight: 650;
  }
  .turn-sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  /* the real veto order: one cell per step, lettered by what it asks for;
     a side choice hugs the pick it belongs to */
  .turn-sequence {
    display: flex;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .turn-sequence li {
    flex: 1 1 0;
    min-width: 1.4rem;
    padding-block: 0.32rem 0.28rem;
    color: var(--mist);
    border-top: 3px solid var(--slot);
    background: color-mix(in srgb, var(--slot) 10%, transparent);
    font: 700 0.75rem/1 var(--body);
    text-align: center;
  }
  .turn-sequence li + li:not(.side) {
    margin-left: 4px;
  }
  .turn-sequence .side {
    flex-grow: 0.65;
    min-width: 1rem;
    margin-left: 1px;
    font-size: 0.62rem;
    font-weight: 600;
  }
  .turn-sequence .past {
    color: color-mix(in srgb, var(--mist) 55%, transparent);
    border-top-color: color-mix(in srgb, var(--slot) 40%, transparent);
    background: none;
  }
  .turn-sequence .current {
    color: var(--board);
    background: var(--slot);
  }
  @container (max-width: 38rem) {
    .turn-rail {
      grid-template-columns: auto 1fr;
      gap: 0.8rem;
    }
    .turn-details {
      grid-column: 1 / -1;
      max-width: none;
    }
  }
</style>
