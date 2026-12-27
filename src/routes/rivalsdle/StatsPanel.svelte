<!-- A player's own record, or why a guest has none. -->
<script lang="ts">
  import { resolve } from '$app/paths'
  import type { PlayerStats } from '#lib/rivalsdle.ts'

  let {
    stats,
    todayGuesses = null,
  }: {
    stats: PlayerStats | null
    /** How many guesses today's solve took, to highlight its bar. */
    todayGuesses?: number | null
  } = $props()

  const figures = $derived(
    stats && [
      { label: 'Played', value: stats.played },
      {
        label: 'Solved',
        value: `${stats.played ? Math.round((stats.solved / stats.played) * 100) : 0}%`,
      },
      { label: 'Streak', value: stats.streak },
      { label: 'Best streak', value: stats.bestStreak },
    ]
  )
  const most = $derived(Math.max(1, ...(stats?.byGuesses ?? [])))
</script>

{#if stats && figures}
  <dl class="figures">
    {#each figures as { label, value } (label)}
      <div>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    {/each}
  </dl>
  <h3>Guesses to solve</h3>
  <ol class="bars">
    {#each stats.byGuesses as count, i (i)}
      <li class={{ today: todayGuesses === i + 1 }}>
        <span>{i + 1}</span>
        <span class={['bar', { zero: count === 0 }]} style:width="{(count / most) * 100}%"
          >{count}</span
        >
      </li>
    {/each}
  </ol>
  <h3>This month</h3>
  <p>
    You have {stats.monthPoints}
    {stats.monthPoints === 1 ? 'point' : 'points'}.
    <a href={resolve('/rivalsdle/leaderboard')}>See the leaderboard</a>
  </p>
{:else}
  <p>
    <a href="/auth/login?returnTo=%2Frivalsdle" data-sveltekit-reload>Log in</a> to keep a streak
    and earn points on the
    <a href={resolve('/rivalsdle/leaderboard')}>monthly leaderboard</a>. Today’s guesses come with
    you.
  </p>
{/if}

<style>
  .figures {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    margin-top: 0.75rem;
    line-height: 1.15;
    text-align: center;
  }
  .figures div {
    display: flex;
    flex-direction: column-reverse;
    justify-content: flex-end;
  }
  .figures dd {
    color: var(--title);
    font: 700 1.75rem/1.15 var(--font-display);
    font-variant-numeric: tabular-nums;
  }
  .bars {
    display: grid;
    gap: var(--sp-xs);
    font-variant-numeric: tabular-nums;
  }
  li {
    display: grid;
    grid-template-columns: 0.875rem 1fr;
    gap: var(--sp-sm);
    align-items: center;
    color: var(--text);
    font-weight: 600;
  }
  .bar {
    min-width: 1.75rem;
    padding: 0.125rem 0.5rem;
    border-radius: var(--r-sm);
    background: var(--accent);
    text-align: right;
  }
  .bar.zero {
    background: rgb(255 255 255 / 8%);
    color: var(--text-muted);
  }
  .today .bar {
    background: var(--teal);
    color: #06211c;
  }
</style>
