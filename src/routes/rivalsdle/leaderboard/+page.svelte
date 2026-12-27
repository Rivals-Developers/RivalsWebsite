<!-- Rivalsdle standings: this month's points, and the streaks still running. -->
<script lang="ts">
  import { Puzzle } from '@lucide/svelte'
  import { resolve } from '$app/paths'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import type { PageProps } from './$types'
  import '#lib/styles/barlow.css'

  let { data }: PageProps = $props()
</script>

<svelte:head><title>Rivalsdle leaderboard</title></svelte:head>

<PageContainer>
  <div class="feed-page">
    <PageHeading
      title="Rivalsdle leaderboard"
      subtitle="Solve in 1 to 6 guesses for 10, 8, 6, 5, 4 or 3 points. A miss earns 1. Points reset on the 1st."
    >
      {#snippet actions()}<a class="play" href={resolve('/rivalsdle')}>Play today</a>{/snippet}
    </PageHeading>

    {#if data.month.length || data.streaks.length}
      <div class="tables">
        <section class="sheet">
          <div class="sheet-head"><h2 class="sheet-title">{data.monthName}</h2></div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th class="n" scope="col">Rank</th>
                  <th scope="col">Player</th>
                  <th class="n" scope="col">Solved</th>
                  <th class="n" scope="col">Points</th>
                </tr>
              </thead>
              <tbody>
                {#each data.month as row (row.profileId)}
                  <tr class={{ me: row.profileId === data.viewerId }}>
                    <td class="n">{row.rank}</td>
                    <td><a href={resolve('/players/[id]', { id: row.profileId })}>{row.name}</a></td
                    >
                    <td class="n">{row.solved}</td>
                    <td class="n strong">{row.points}</td>
                  </tr>
                {:else}
                  <tr><td colspan="4">Nobody has finished a game this month.</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
        <section class="sheet">
          <div class="sheet-head"><h2 class="sheet-title">Current streaks</h2></div>
          <div class="table-scroll">
            <table>
              <thead>
                <tr>
                  <th class="n" scope="col">Rank</th>
                  <th scope="col">Player</th>
                  <th class="n" scope="col">Days</th>
                </tr>
              </thead>
              <tbody>
                {#each data.streaks as row (row.profileId)}
                  <tr class={{ me: row.profileId === data.viewerId }}>
                    <td class="n">{row.rank}</td>
                    <td><a href={resolve('/players/[id]', { id: row.profileId })}>{row.name}</a></td
                    >
                    <td class="n strong">{row.streak}</td>
                  </tr>
                {:else}
                  <tr><td colspan="3">No streaks are running.</td></tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    {:else}
      <EmptyState
        icon={Puzzle}
        title="No games finished yet"
        text="Log in and solve today’s player to get on the board."
      />
    {/if}
  </div>
</PageContainer>

<style>
  .tables {
    display: grid;
    grid-template-columns: 3fr 2fr;
    gap: var(--sp-lg);
    align-items: start;
  }
  table {
    width: 100%;
    margin-top: 0.25rem;
    font: 500 1rem/1.4 var(--font-body);
    font-variant-numeric: tabular-nums;
  }
  th {
    font-size: var(--fs-body);
    font-weight: 600;
    text-align: left;
  }
  th,
  td {
    padding: 0.5625rem 1rem;
    overflow-wrap: anywhere;
  }
  tbody tr {
    border-top: 1px solid rgb(255 255 255 / 7%);
    transition: background-color 150ms ease;
  }
  .n {
    width: 1%;
    text-align: right;
    white-space: nowrap;
  }
  .strong,
  td a {
    color: var(--text);
    font-weight: 600;
  }
  .me {
    background: rgb(192 132 252 / 18%);
  }
  .me td a {
    color: var(--accent-text);
  }
  .play {
    display: inline-flex;
    align-items: center;
    min-height: 2.75rem;
    padding: 0 1.125rem;
    border-radius: var(--r-lg);
    background: var(--main);
    color: var(--main-ink);
    font-weight: 700;
    transition: background-color 150ms ease;
    clip-path: var(--clip);
    outline-color: var(--main-ink);
    outline-offset: -5px;
  }
  @media (hover: hover) {
    tbody tr:hover {
      background: var(--row-hover);
    }
    td a:hover {
      text-decoration: underline;
    }
    .play:hover {
      background: var(--main-hover);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .play:active {
      transform: scale(0.97);
    }
  }
  @media (max-width: 900px) {
    .tables {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
