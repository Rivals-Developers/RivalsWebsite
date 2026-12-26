<!-- Rivalsdle: guess the day's mystery player in six tries. -->
<script lang="ts">
  import { ChartColumnBig, CircleQuestionMark, Flame, Puzzle, Trophy } from '@lucide/svelte'
  import { onDestroy, onMount } from 'svelte'
  import { refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import {
    CLUES,
    MAX_GUESSES,
    type GameState,
    type GuessRow,
    type PlayerStats,
  } from '#lib/rivalsdle.ts'
  import GameDialog from './GameDialog.svelte'
  import HowToPlay from './HowToPlay.svelte'
  import PlayerPicker from './PlayerPicker.svelte'
  import Result from './Result.svelte'
  import StatsPanel from './StatsPanel.svelte'
  import Tile from './Tile.svelte'
  import type { PageProps } from './$types'
  import '#lib/styles/barlow.css'

  let { data }: PageProps = $props()

  /** Six tiles turning over, 0.2s apart and 0.5s each. */
  const REVEAL_MS = 1500
  const GUEST_GAME = 'rivalsdle'
  const HELP_SEEN = 'rivalsdle-help'

  let game = $derived(data.game)
  let stats = $derived(data.stats)
  const guest = $derived(!stats)
  let saving = $state(false)
  let problem = $state('')
  /** The row turning over; the result waits for it. */
  let revealing = $state<number | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let help = $state<GameDialog>()
  let record = $state<GameDialog>()

  const guessed = $derived(game?.rows.map((r) => r.player.id) ?? [])
  const choices = $derived(data.players.filter((p) => !guessed.includes(p.id)))
  const over = $derived(game !== null && game.status !== 'playing' && revealing === null)

  // Private browsing can refuse storage. The game still works, it just isn't remembered.
  function read(key: string): string | null {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  function write(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch {
      // Not remembered.
    }
  }
  /** The guesses this browser made today without an account. */
  function guestGuesses(day: string): string[] {
    try {
      const saved = JSON.parse(read(GUEST_GAME) ?? 'null')
      const known = new Set(data.players.map((p) => p.id))
      if (saved?.day !== day || !Array.isArray(saved.guesses)) return []
      return saved.guesses.filter((id: string) => known.has(id)).slice(0, MAX_GUESSES)
    } catch {
      return []
    }
  }

  async function send(guesses: string[]): Promise<boolean> {
    if (!game) return false
    saving = true
    problem = ''
    try {
      const response = await fetch(resolve('/api/rivalsdle'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ day: game.day, guesses }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result) {
        problem = result?.message ?? 'That guess didn’t go through. Try again.'
        // The day turned over while the page was open.
        if (response.status === 409) await refreshAll()
        return false
      }
      ;({ game, stats } = result as { game: GameState; stats: PlayerStats | null })
      return true
    } catch {
      problem = 'That guess didn’t go through. Check your connection and try again.'
      return false
    } finally {
      saving = false
    }
  }

  async function guess(id: string) {
    if (!game || saving || revealing !== null) return
    const before = guessed.length
    // Held from now on, so the result can't flash up before its tiles turn over.
    revealing = before
    if (!(await send([...guessed, id])) || guessed.length <= before) {
      revealing = null
      return
    }
    revealing = guessed.length - 1
    if (guest) write(GUEST_GAME, JSON.stringify({ day: game.day, guesses: guessed }))
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    timer = setTimeout(() => (revealing = null), calm ? 0 : REVEAL_MS)
  }

  onMount(async () => {
    if (!game) return
    const mine = guestGuesses(game.day)
    // Restores a guest's board, or moves it to their account once they log in.
    if (mine.length && !guessed.length && (await send(mine)) && !guest) write(GUEST_GAME, null)
    if (!guessed.length && !read(HELP_SEEN)) help?.open()
    write(HELP_SEEN, '1')
  })
  onDestroy(() => clearTimeout(timer))
</script>

<svelte:head><title>Rivalsdle</title></svelte:head>

{#snippet row(name: string, { player, marks }: GuessRow, number: number | null, turning = false)}
  <li class={['guess', { reveal: turning, answer: number === null }]}>
    <div class="row-head">
      {#if number !== null}<span class="guess-num" aria-hidden="true">{number}</span>{/if}
      <h2 class="name">{name}</h2>
    </div>
    <div class="six">
      {#each marks as mark, clue (clue)}<Tile {clue} {player} {mark} />{/each}
    </div>
  </li>
{/snippet}

<PageContainer>
  <div class="rivalsdle">
    <header>
      <div class="tools left">
        <button type="button" class="tool" aria-label="How to play" onclick={() => help?.open()}>
          <CircleQuestionMark size={20} />
        </button>
        <a href={resolve('/rivalsdle/leaderboard')} class="tool" aria-label="Leaderboard">
          <Trophy size={20} />
        </a>
      </div>
      <h1>Rivalsdle</h1>
      <div class="tools right">
        <button
          type="button"
          class={[
            'tool stats',
            { 'has-streak': Boolean(stats && stats.streak > 0 && revealing === null) },
          ]}
          aria-label={stats ? `Your stats. ${stats.streak}-day streak` : 'Your stats'}
          onclick={() => record?.open()}
        >
          {#if stats && stats.streak > 0 && revealing === null}
            <span class="streak">
              <Flame size={15} class="flame" aria-hidden="true" />
              {stats.streak}
            </span>
          {/if}
          <ChartColumnBig size={20} />
        </button>
      </div>
    </header>

    {#if game}
      {#if over}
        <Result {game} {stats} />
      {:else}
        <p class="tagline">Guess today’s Rivals player</p>
        <PlayerPicker
          players={choices}
          guessNumber={Math.min((revealing ?? guessed.length) + 1, MAX_GUESSES)}
          maxGuesses={MAX_GUESSES}
          disabled={saving || revealing !== null}
          onpick={guess}
        />
      {/if}
      <p class="problem" role="alert">{problem}</p>

      <div class="six columns" aria-hidden="true">
        {#each CLUES as clue (clue)}<span>{clue}</span>{/each}
      </div>
      <ol class="board" aria-label="Your guesses" aria-live="polite">
        {#each game.rows as guessRow, i (guessRow.player.id)}
          {@render row(guessRow.player.name, guessRow, i + 1, i === revealing)}
        {/each}
        {#each { length: MAX_GUESSES - game.rows.length }, i (i)}
          <li class={['six empty', { next: i === 0 && !over }]} aria-hidden="true">
            {#each CLUES as clue (clue)}<span></span>{/each}
          </li>
        {/each}
        {#if over && game.status === 'missed' && game.answer}
          {@render row(`Answer: ${game.answer.player.name}`, game.answer, null)}
        {/if}
      </ol>
    {:else}
      <EmptyState
        icon={Puzzle}
        title="No player to guess today"
        text="The game needs players with at least 10 career maps. Check back after more matches are in."
      />
    {/if}
  </div>
</PageContainer>

<GameDialog bind:this={help} title="How to play"><HowToPlay /></GameDialog>
<GameDialog bind:this={record} title="Your stats">
  <StatsPanel {stats} todayGuesses={over && game?.status === 'solved' ? game.rows.length : null} />
</GameDialog>

<style src="./page.css"></style>
