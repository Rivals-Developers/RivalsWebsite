<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import Leaderboard from '../../leaderboard/+page.svelte'

  let { data } = $props()

  const LABELS = {
    regular: 'Regular season (now)',
    stages: 'Swiss and LCQ',
    playoffs: 'Playoffs start',
    late: 'Before the final',
  }
  const leaderboardProps = $derived({
    data: data.leaderboard,
  } as unknown as ComponentProps<typeof Leaderboard>)
</script>

<!-- Full reloads, so each phase opens on the stage the real page would pick. -->
<nav class="phases" aria-label="Preview phase">
  <span>Preview, invented teams:</span>
  {#each data.phases as phase (phase)}
    <a
      href="?phase={phase}"
      data-sveltekit-reload
      aria-current={phase === data.phase ? 'page' : undefined}
    >
      {LABELS[phase]}
    </a>
  {/each}
</nav>
<Leaderboard {...leaderboardProps} />

<style>
  .phases {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    justify-content: center;
    padding: 0.75rem 1rem 0;
    font-size: 0.8125rem;
  }
  a {
    text-decoration: underline;
  }
  a[aria-current] {
    font-weight: 700;
    text-decoration: none;
  }
</style>
