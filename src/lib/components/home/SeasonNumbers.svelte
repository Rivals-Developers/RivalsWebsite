<!-- Season totals and the row of team logos. -->
<script lang="ts">
  let {
    stats,
    logos,
  }: { stats: { teams: number; players: number; matchesPlayed: number }; logos: string[] } =
    $props()
</script>

<dl class="numbers">
  <div>
    <dt>Teams</dt>
    <dd>{stats.teams}</dd>
  </div>
  <div>
    <dt>Players</dt>
    <dd>{stats.players}</dd>
  </div>
  <div>
    <dt>Matches played</dt>
    <dd>{stats.matchesPlayed}</dd>
  </div>
</dl>

{#if logos.length > 0}
  <div class="logos">
    {#each logos as logo, i (i)}
      <img src={logo} alt="" class="logo" loading="lazy" />
    {/each}
  </div>
{/if}

<style>
  .numbers {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-md) var(--sp-xl);
  }

  .numbers div {
    display: flex;
    flex-direction: column-reverse;
  }

  .numbers dt {
    font-size: var(--fs-label);
    color: rgba(255, 255, 255, 0.65);
  }

  .numbers dd {
    color: var(--heading);
    font-size: var(--fs-heading);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .logos {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-md);
    margin-top: var(--sp-lg);
  }

  .logo {
    width: 3rem;
    height: 3rem;
    object-fit: contain;
  }
</style>
