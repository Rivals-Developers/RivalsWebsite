<!-- The end of a game: who it was, the result to share, and when the next one starts. -->
<script lang="ts">
  import { refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { agentIconUrl } from '#lib/icons.ts'
  import { pointsFor, shareText, type GameState, type PlayerStats } from '#lib/rivalsdle.ts'

  let { game, stats }: { game: GameState; stats: PlayerStats | null } = $props()

  const solved = $derived(game.status === 'solved')
  const tries = $derived(game.rows.length)
  const points = $derived(pointsFor({ solved, tries }))
  const portrait = $derived(agentIconUrl(game.answer?.player.agent))
  const summary = $derived.by(() => {
    const how = solved ? `Solved in ${tries}.` : ''
    if (!stats) return how
    const earned = `You earned ${points} ${points === 1 ? 'point' : 'points'}`
    if (!solved) return `${earned} for playing. A new streak starts with your next solve.`
    return `${how} ${earned} and your streak is ${stats.streak} ${stats.streak === 1 ? 'day' : 'days'}.`
  })

  let copied = $state<'yes' | 'failed' | null>(null)
  const text = $derived(
    shareText({
      number: game.number,
      rows: game.rows,
      solved,
      streak: stats?.streak ?? 0,
      url: page.url.origin + resolve('/rivalsdle'),
    })
  )
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      copied = 'yes'
    } catch {
      copied = 'failed'
    }
  }

  // Set in the browser only, so the server's clock never shows.
  let minutesLeft = $state<number | null>(null)
  $effect(() => {
    const tick = () =>
      (minutesLeft = Math.max(0, Math.ceil((Date.parse(game.nextAt) - Date.now()) / 60_000)))
    tick()
    const timer = setInterval(tick, 15_000)
    return () => clearInterval(timer)
  })
</script>

<section class={['result', { solved }]}>
  {#if portrait}<img src={portrait} alt="" width="96" height="96" />{/if}
  <h2>{solved ? `It’s ${game.answer?.player.name}!` : `It was ${game.answer?.player.name}`}</h2>
  {#if summary}<p>{summary}</p>{/if}
  {#if !stats}
    <p>
      <a href="/auth/login?returnTo=%2Frivalsdle" data-sveltekit-reload>Log in</a> to count this
      game
      {solved ? 'toward a streak' : 'on the leaderboard'}.
    </p>
  {/if}
  <div class="actions">
    <button type="button" class="primary" onclick={copy}>
      {copied === 'yes' ? 'Copied' : 'Copy for Discord'}
    </button>
    {#if game.answer}
      <a class="secondary" href={resolve('/players/[id]', { id: game.answer.player.id })}
        >View profile</a
      >
    {/if}
  </div>
  <p class="sr-only" aria-live="polite">{copied === 'yes' ? 'Result copied' : ''}</p>
  {#if copied === 'failed'}
    <p>Your browser blocked copying. Select this instead:</p>
    <pre>{text}</pre>
  {/if}
  <div class="footer">
    {#if minutesLeft === 0}
      <button type="button" class="link" onclick={() => refreshAll()}>Play the next one</button>
    {:else if minutesLeft !== null}
      <span class="timer">Next player in {Math.floor(minutesLeft / 60)}h {minutesLeft % 60}m</span>
    {/if}
    <a class="link" href={resolve('/rivalsdle/leaderboard')}>Leaderboard</a>
  </div>
</section>

<style>
  .result {
    margin: 0.875rem 0 1.25rem;
    text-align: center;
    font: 500 1rem/1.45 var(--font-body);
  }
  img {
    width: 5.75rem;
    height: 5.75rem;
    margin: 0 auto 0.625rem;
    border-radius: var(--surface-radius);
    background: var(--background);
    outline: 1px solid rgb(255 255 255 / 12%);
    outline-offset: -1px;
    object-fit: cover;
    object-position: top center;
  }
  .solved img {
    box-shadow: 0 0 0 2px rgb(74 222 128 / 45%);
  }
  h2 {
    color: var(--title);
    font: 700 1.875rem/1.1 var(--font-display);
    overflow-wrap: anywhere;
  }
  p {
    margin-top: 0.25rem;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--sp-sm);
    margin: 0.875rem 0 0.75rem;
  }
  .primary,
  .secondary {
    display: inline-flex;
    align-items: center;
    min-height: 2.75rem;
    padding: 0 1.25rem;
    border-radius: var(--r-lg);
    font: 700 0.9375rem var(--font-display);
    cursor: pointer;
    transition: background-color 150ms ease;
  }
  .primary {
    clip-path: var(--clip);
    background: var(--main);
    color: var(--main-ink);
    outline-color: var(--main-ink);
    outline-offset: -5px;
  }
  .secondary {
    border: 1px solid var(--surface-border);
    background: rgb(236 228 248 / 10%);
    color: var(--text);
  }
  @media (hover: hover) {
    .primary:hover {
      background: var(--main-hover);
    }
    .secondary:hover {
      background: rgb(236 228 248 / 18%);
    }
    p a:hover,
    .link:hover {
      text-decoration: underline;
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    .primary:active,
    .secondary:active {
      transform: scale(0.97);
    }
  }
  .footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--sp-sm) var(--sp-lg);
    margin-top: 0.5rem;
    font-size: var(--fs-lead);
  }
  .timer {
    font-variant-numeric: tabular-nums;
  }
  p a,
  .link {
    color: var(--accent-text);
    font-weight: 600;
    cursor: pointer;
  }
  pre {
    display: inline-block;
    max-width: 100%;
    margin-top: 0.5rem;
    padding: 0.75rem 1rem;
    overflow-x: auto;
    border-radius: var(--r-lg);
    background: var(--background);
    color: var(--text);
    text-align: left;
    white-space: pre-wrap;
    user-select: all;
  }
</style>
