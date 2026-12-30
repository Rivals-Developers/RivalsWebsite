<!-- The roster as cards: each player's Discord picture, else their most played agent, else initials. -->
<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { resolve } from '$app/paths'
  import { agentIconUrl } from '#lib/icons.ts'
  import { notableRoles, type RosterRole } from '#lib/teams/roles.ts'

  type Player = {
    profile_id?: string | null
    display_name: string | null
    player_name: string | null
    role: string
    roles: RosterRole[]
    avatar_url: string | null
    agent: string | null
    stats: { acs: number | null; kd: number | null; adr: number | null } | null
  }

  let { players }: { players: Player[] } = $props()

  /** Up to seven fit side by side; a bigger roster splits into two even rows. */
  const columns = $derived(
    players.length > 7 ? Math.ceil(players.length / 2) : Math.max(players.length, 5)
  )

  /** One player without stats gets dashes; a team with none at all skips the row. */
  const hasStats = $derived(players.some((p) => p.stats))

  /** Discord avatar URLs stop working once a player changes their picture. */
  const broken = new SvelteSet<string>()

  const nameOf = (player: Player) => player.display_name ?? player.player_name ?? 'Player'

  const fmt = (value: number | null | undefined, digits: number) =>
    value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(digits)
</script>

{#snippet card(player: Player)}
  {const avatar = $derived(
    player.avatar_url && !broken.has(player.avatar_url) ? player.avatar_url : null
  )}
  {const agent = $derived(agentIconUrl(player.agent))}
  {const roles = $derived(notableRoles(player.roles))}
  <span class={['face', { captain: player.role === 'captain' }]}>
    {#if avatar}
      <img
        class="picture"
        src={avatar}
        alt=""
        referrerpolicy="no-referrer"
        onerror={() => broken.add(avatar)}
      />
    {:else if agent}
      <img class="picture" src={agent} alt="" />
    {:else}
      <span class="picture initial" aria-hidden="true">{nameOf(player).slice(0, 2)}</span>
    {/if}
  </span>
  <span class="who">
    <span class="name">{nameOf(player)}</span>
    {#if roles}<span class="role">{roles}</span>{/if}
  </span>
  {#if hasStats}
    <span class="stats">
      <span><b>{fmt(player.stats?.acs, 0)}</b> <small>ACS</small></span>
      <span><b>{fmt(player.stats?.kd, 2)}</b> <small>K/D</small></span>
      <span><b>{fmt(player.stats?.adr, 0)}</b> <small>ADR</small></span>
    </span>
  {/if}
{/snippet}

<ul class="lineup" style:--columns={columns}>
  {#each players as player, i (player.profile_id ?? i)}
    <li>
      {#if player.profile_id}
        <a class="card" href={resolve(`players/${player.profile_id}`)}>{@render card(player)}</a>
      {:else}
        <div class="card">{@render card(player)}</div>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .lineup {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    gap: var(--sp-sm);
    margin: 0;
    padding: 0 1.5rem 1.5rem;
    list-style: none;
  }

  .card {
    display: flex;
    flex-direction: column;
    align-items: center;
    height: 100%;
    overflow: hidden;
    border: 1px solid var(--surface-border);
    border-radius: var(--r-lg);
    background: var(--secondary-background);
    color: #e4dcf0;
    text-align: center;
    text-decoration: none;
    transition: border-color 0.15s;
  }

  a.card:hover {
    border-color: var(--teal);
  }

  a.card:hover .name {
    color: var(--teal-text);
  }

  .face {
    position: relative;
    flex-shrink: 0;
    width: 5.5rem;
    height: 5.5rem;
    margin-top: 1.25rem;
  }

  .picture {
    width: 100%;
    height: 100%;
    border-radius: 50%;
    object-fit: cover;
    background: #2c1759;
    box-shadow: 0 0 0 3px #fff;
  }

  .captain .picture {
    box-shadow: 0 0 0 3px var(--gold);
  }

  .initial {
    display: grid;
    place-content: center;
    font-size: var(--fs-figure);
    font-weight: 700;
    color: var(--accent-text);
    text-transform: uppercase;
  }

  .who {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    min-width: 0;
    margin-block: 0.75rem;
    padding-inline: 0.75rem;
  }

  .name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--fs-title);
    font-weight: 700;
    line-height: 1.25;
    color: var(--title);
  }

  .role {
    font-size: var(--fs-label);
    font-weight: 600;
  }

  .captain ~ .who .role {
    color: var(--gold-text);
  }

  /* Pinned to the bottom, so the numbers line up across cards with and without a role. */
  .stats {
    display: flex;
    justify-content: space-around;
    width: 100%;
    margin-top: auto;
    padding: 0.625rem 0.5rem;
    background: #22103f;
    font-variant-numeric: tabular-nums;
  }

  .stats > span {
    display: flex;
    flex-direction: column;
    line-height: 1.25;
  }

  .stats b {
    font-size: var(--fs-title);
    font-weight: 700;
    color: var(--title);
  }

  .stats small {
    font-size: var(--fs-micro);
    font-weight: 600;
  }

  @media (max-width: 900px) {
    /* Rows of three; a short last row stretches to fill the width. */
    .lineup {
      display: flex;
      flex-wrap: wrap;
    }

    .lineup li {
      flex: 1 1 30%;
      min-width: 0;
    }
  }

  /* Phones: one slim row per player. */
  @media (max-width: 640px) {
    .lineup {
      flex-flow: column nowrap;
      gap: var(--sp-xs);
      padding: 0 0.875rem 0.875rem;
    }

    .card {
      flex-direction: row;
      gap: 0.625rem;
      text-align: left;
    }

    .face {
      width: 2.75rem;
      height: 2.75rem;
      margin: 0.625rem 0 0.625rem 0.75rem;
    }

    .picture,
    .captain .picture {
      box-shadow: 0 0 0 2px var(--ring, rgba(255, 255, 255, 0.85));
    }

    .captain {
      --ring: var(--gold);
    }

    .initial {
      font-size: var(--fs-title);
    }

    .who {
      flex: 1;
      align-items: flex-start;
      margin-block: 0;
      padding: 0;
    }

    .name {
      white-space: normal;
      overflow-wrap: anywhere;
      font-size: var(--fs-body);
      line-height: 1.2;
    }

    .stats {
      flex-shrink: 0;
      justify-content: space-between;
      gap: var(--sp-sm);
      width: 8.5rem;
      align-items: center;
      align-self: stretch;
      margin-top: 0;
      padding: 0 0.75rem;
      text-align: right;
    }

    .stats b {
      font-size: var(--fs-body);
    }
  }
</style>
