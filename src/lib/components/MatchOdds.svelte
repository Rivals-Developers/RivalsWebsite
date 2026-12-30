<script lang="ts">
  import { formatMultiplier, type MatchOdds } from '#lib/predictions.ts'

  interface Props {
    odds: MatchOdds
    teamA: { id?: string; name?: string } | null
    teamB: { id?: string; name?: string } | null
  }

  let { odds, teamA, teamB }: Props = $props()

  const a = $derived(teamA?.id ? odds.teams[teamA.id] : undefined)
  const b = $derived(teamB?.id ? odds.teams[teamB.id] : undefined)
  const percent = (share: number) => Math.round(share * 100)
</script>

<!-- How members predict a match: the split of their points, and what each side pays. -->
{#if a && b}
  <span class="odds">
    <span class="sr-only">
      Prediction odds: {teamA?.name} pays {formatMultiplier(a.multiplier)} with {percent(a.share)}%
      of the points, {teamB?.name} pays {formatMultiplier(b.multiplier)} with {percent(b.share)}%.
    </span>
    <span class="pays" aria-hidden="true">{formatMultiplier(a.multiplier)}</span>
    <span class="bar" aria-hidden="true">
      <span class="fill" style:width="{a.share * 100}%"></span>
    </span>
    <span class="pays pays-b" aria-hidden="true">{formatMultiplier(b.multiplier)}</span>
  </span>
{/if}

<style>
  .odds {
    display: grid;
    grid-template-columns: 3.25rem minmax(0, 1fr) 3.25rem;
    align-items: center;
    gap: var(--sp-sm);
    width: 100%;
    max-width: 22rem;
    margin-inline: auto;
  }

  .pays {
    font-size: var(--fs-label);
    font-weight: 700;
    text-align: right;
    color: rgba(255, 255, 255, 0.85);
    font-variant-numeric: tabular-nums;
  }

  .pays-b {
    text-align: left;
  }

  .bar {
    display: flex;
    gap: 2px;
    height: 0.3125rem;
    overflow: hidden;
    border-radius: var(--r-sm);
    background: rgba(255, 255, 255, 0.24);
  }

  .fill {
    border-right: 2px solid #17102a;
    background: var(--accent-text);
  }
</style>
