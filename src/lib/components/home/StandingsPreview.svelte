<!-- The top of the active season's standings, with the season totals underneath. -->
<script lang="ts">
  import { resolve } from '$app/paths'

  let {
    teams,
    stats,
  }: {
    teams: Array<{ id: string; name: string; logo_url: string | null; rank: number }>
    stats: { teams: number; players: number; matchesPlayed: number }
  } = $props()

  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
</script>

<div class="ruled">
  <ol>
    {#each teams as team (team.id)}
      <li>
        <a href={resolve(`teams/${team.id}`)} class="row">
          <span class="rank">{team.rank}</span>
          {#if team.logo_url}
            <img src={team.logo_url} alt="" class="logo" loading="lazy" />
          {:else}
            <span class="logo logo-blank"></span>
          {/if}
          <span class="name">{team.name}</span>
        </a>
      </li>
    {/each}
  </ol>
  <p class="totals">
    {count(stats.teams, 'team', 'teams')} · {count(stats.players, 'player', 'players')} ·
    {count(stats.matchesPlayed, 'match', 'matches')} played
  </p>
</div>

<style>
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  li + li {
    border-top: 1px solid rgba(255, 255, 255, 0.06);
  }

  .row {
    display: flex;
    align-items: center;
    gap: var(--sp-md);
    padding: 0.5rem 1rem;
    color: var(--text);
    text-decoration: none;
    transition: background 0.15s;
  }

  .row:hover {
    background: var(--row-hover);
  }

  .rank {
    min-width: 1.25rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    text-align: center;
    color: var(--accent-text);
  }

  .logo {
    flex-shrink: 0;
    width: 2rem;
    height: 2rem;
    border-radius: var(--r-md);
    object-fit: contain;
  }

  .logo-blank {
    background: rgba(255, 255, 255, 0.06);
  }

  .name {
    min-width: 0;
    font-size: var(--fs-body);
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .totals {
    padding: 0.5rem 1rem;
    font-size: var(--fs-label);
    color: rgba(255, 255, 255, 0.65);
  }
</style>
