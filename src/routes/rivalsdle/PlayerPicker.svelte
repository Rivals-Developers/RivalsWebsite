<!-- The guess box: type part of a name, then pick a player. Picking makes the guess. -->
<script lang="ts">
  type Player = { id: string; name: string }
  let {
    players,
    guessNumber,
    maxGuesses,
    disabled = false,
    onpick,
  }: {
    /** Who can still be guessed, by name. */
    players: Player[]
    guessNumber: number
    maxGuesses: number
    disabled?: boolean
    onpick: (id: string) => void
  } = $props()

  let text = $state('')
  let open = $state(false)
  let active = $state(0)
  let list = $state<HTMLUListElement>()

  const plain = (s: string) =>
    s
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
  const matches = $derived.by(() => {
    const query = plain(text.trim())
    const hits = players.filter((p) => plain(p.name).includes(query))
    // Names that start with the text come first.
    return query ? hits.toSorted((a, b) => starts(b, query) - starts(a, query)) : hits
  })
  const starts = (p: Player, query: string) => Number(plain(p.name).startsWith(query))

  $effect(() => {
    if (open) list?.children[active]?.scrollIntoView({ block: 'nearest' })
  })

  function pick(player: Player | undefined) {
    if (!player || disabled) return
    text = ''
    open = false
    active = 0
    onpick(player.id)
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (open) active = Math.max(0, Math.min(matches.length - 1, active + step))
      open = true
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (open) pick(matches[active])
    } else if (event.key === 'Escape') open = false
  }
</script>

<div class={['picker', { busy: disabled }]} aria-busy={disabled}>
  <input
    type="text"
    role="combobox"
    aria-label="Guess {guessNumber} of {maxGuesses}, player name"
    aria-expanded={open}
    aria-controls="rivalsdle-players"
    aria-autocomplete="list"
    aria-activedescendant={open && matches.length ? `rivalsdle-player-${active}` : undefined}
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    placeholder="Guess {guessNumber} of {maxGuesses} — search players"
    bind:value={text}
    oninput={() => {
      open = true
      active = 0
    }}
    onclick={() => (open = true)}
    onblur={() => (open = false)}
    {onkeydown}
  />
  {#if open}
    <!-- mousedown would take focus from the box and close the list before the click lands. -->
    <ul
      id="rivalsdle-players"
      role="listbox"
      aria-label="Players"
      bind:this={list}
      onmousedown={(e) => e.preventDefault()}
    >
      {#each matches as player, i (player.id)}
        <!-- The box handles the keys. -->
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          id="rivalsdle-player-{i}"
          role="option"
          aria-selected={i === active}
          aria-disabled={disabled || undefined}
          onpointermove={() => (active = i)}
          onclick={() => pick(player)}
        >
          {player.name}
        </li>
      {:else}
        <li class="none">No players with that name</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .picker {
    position: relative;
    margin: 0.875rem 0 1.125rem;
  }
  input {
    width: 100%;
    min-height: 3.125rem;
    padding: 0.625rem 1rem;
    border: 1.5px solid rgb(236 228 248 / 38%);
    border-radius: var(--r-lg);
    background: var(--background);
    color: var(--text);
    font: 500 1rem/1.35 var(--font-body);
    transition:
      border-color 150ms ease,
      box-shadow 150ms ease;
  }
  input::placeholder {
    color: rgb(236 228 248 / 68%);
  }
  input:focus {
    border-color: var(--teal);
    outline: 2px solid transparent;
    box-shadow: 0 0 0 1px rgb(94 234 212 / 30%);
  }
  ul {
    position: absolute;
    z-index: 5;
    top: calc(100% + 0.375rem);
    right: 0;
    left: 0;
    max-height: 14.75rem;
    margin: 0;
    padding: 0.3125rem;
    overflow: auto;
    overscroll-behavior: contain;
    border: 1px solid rgb(255 255 255 / 18%);
    border-radius: var(--surface-radius);
    background: var(--background);
    box-shadow: 0 16px 38px rgb(0 0 0 / 54%);
    list-style: none;
  }
  li {
    padding: 0.625rem 0.6875rem;
    border-radius: var(--r-md);
    color: var(--text);
    font: 500 0.9375rem/1.3 var(--font-body);
    cursor: pointer;
  }
  li[aria-selected='true'] {
    background: var(--accent);
  }
  .busy li[role='option'] {
    opacity: 0.7;
    cursor: progress;
  }
  .none {
    color: var(--text-muted);
    cursor: default;
  }
</style>
