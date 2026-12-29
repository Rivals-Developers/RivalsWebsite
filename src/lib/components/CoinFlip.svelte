<script lang="ts">
  import type { Snippet } from 'svelte'
  import { teamAbbreviation, type VetoTeam } from './vetoPresentation'

  // Spins a two-faced coin (heads = first team, tails = second) and lands on the winner.
  // Re-mount it (e.g. with {#key}) to play it again.
  // children render once the coin lands (e.g. the winner's Team 1 / Team 2 choice).
  let { teams, winnerId, children }: { teams: VetoTeam[]; winnerId: string; children?: Snippet } =
    $props()

  const [heads, tails] = $derived(teams)
  const winner = $derived(teams.find((t) => t.id === winnerId) ?? heads)
  // Five full turns, plus a half turn when tails wins.
  const endTurn = $derived(winnerId === tails?.id ? 1980 : 1800)
  let landed = $state(false)
</script>

<div class="coin-flip" style:--end="{endTurn}deg">
  <div class="coin" onanimationend={() => (landed = true)}>
    {#each [heads, tails] as team, i (i)}
      <span class={['face', { back: i === 1 }]}>
        {#if team.logo}<img src={team.logo} alt={team.name} />{:else}{teamAbbreviation(
            team.name,
            team.tag
          )}{/if}
      </span>
    {/each}
  </div>
  <p class="result" aria-live="polite">
    {#if landed}<strong>{winner.name}</strong> won the coin flip{:else}Flipping…{/if}
  </p>
  {#if landed}{@render children?.()}{/if}
</div>

<style>
  .coin-flip {
    display: grid;
    justify-items: center;
    gap: var(--sp-md);
    padding: 1rem 0;
    perspective: 40rem;
  }
  .coin {
    position: relative;
    width: 5.5rem;
    aspect-ratio: 1;
    transform-style: preserve-3d;
    animation: flip 1.8s cubic-bezier(0.2, 0.7, 0.2, 1) forwards;
  }
  .face {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 3px solid var(--accent-text, #e7c46b);
    background: radial-gradient(circle at 35% 30%, #f3d98a, #b8902f);
    color: #2a1f05;
    font-weight: 700;
    font-size: var(--fs-title);
    backface-visibility: hidden;
  }
  .face img {
    width: 75%;
    height: 75%;
    object-fit: contain;
  }
  .back {
    transform: rotateY(180deg);
    background: radial-gradient(circle at 35% 30%, #e3e3ea, #8d8d99);
  }
  .result {
    margin: 0;
    min-height: 1.5em;
  }
  @keyframes flip {
    0% {
      transform: translateY(0) rotateY(0);
    }
    45% {
      transform: translateY(-2.5rem) rotateY(calc(var(--end) * 0.6));
    }
    100% {
      transform: translateY(0) rotateY(var(--end));
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .coin {
      animation-duration: 1ms;
    }
  }
</style>
