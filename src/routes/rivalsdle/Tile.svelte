<!-- One square on the board: a player's clue, colored by how close it is to the answer. -->
<script lang="ts">
  import { ArrowDown, ArrowUp, Check } from '@lucide/svelte'
  import { agentIconUrl, rankIconUrlByKey } from '#lib/icons.ts'
  import { parseRank } from '#lib/ranks/ranks.ts'
  import { CLUES, type GuessView, type Mark } from '#lib/rivalsdle.ts'

  let {
    clue,
    player,
    mark,
  }: {
    /** Index into CLUES. */
    clue: number
    player: Omit<GuessView, 'id' | 'name'>
    mark: Mark
  } = $props()

  const FINISHES = ['1st', '2nd', '3rd', '4–8', '9+']
  const SHORT_RANKS: Record<string, string> = {
    Platinum: 'Plat',
    Diamond: 'Dia',
    Ascendant: 'Asc',
    Immortal: 'Imm',
  }
  // What the arrow means: the answer is …
  const DIRECTIONS = [
    null,
    null,
    ['higher', 'lower'],
    ['later', 'earlier'],
    ['higher', 'lower'],
    ['better', 'worse'],
  ]

  const rank = $derived(parseRank(player.rank))
  const finish = $derived(player.finish && FINISHES[player.finish - 1])
  const picture = $derived(
    clue === 0
      ? player.team?.logo
      : clue === 1
        ? agentIconUrl(player.agent)
        : clue === 2
          ? rankIconUrlByKey(rank?.imageKey)
          : null
  )
  /** The words under a picture, or the big number. */
  const label = $derived(
    [
      player.team && (player.team.tag || player.team.name),
      player.agent,
      rank && [SHORT_RANKS[rank.name] ?? rank.name, rank.tier].filter(Boolean).join(' '),
      player.season && `S${player.season}`,
      player.acs?.toString(),
      finish,
    ][clue]
  )
  const Arrow = $derived(mark.direction > 0 ? ArrowUp : ArrowDown)
  const dirWord = $derived.by(() => {
    const [up, down] = DIRECTIONS[clue] ?? []
    const word = mark.direction > 0 ? up : mark.direction < 0 ? down : null
    return word ? word[0].toUpperCase() + word.slice(1) : null
  })
  const spoken = $derived.by(() => {
    const value = [player.team?.name, player.agent, player.rank, label, label, label][clue]
    const [up, down] = DIRECTIONS[clue] ?? []
    const where = mark.direction > 0 ? up : mark.direction < 0 ? down : null
    const result = { match: 'match', close: 'close', miss: 'no match', unknown: 'unknown' }[
      mark.result
    ]
    return `${CLUES[clue]} ${value ?? ''}: ${result}${where ? `, the answer is ${where}` : ''}`
  })
</script>

<div class={['tile', mark.result]} style:--i={clue} title={spoken}>
  <span class="sr-only">{spoken}</span>
  <span class="face" aria-hidden="true">
    {#if !label}
      <b class="missing">?</b>
      <span class="hint na"><span class="hint-word">No data</span></span>
    {:else if clue < 3}
      <span class={['picture', { portrait: clue === 1, logo: clue === 0, rank: clue === 2 }]}>
        {#if picture}
          <img src={picture} alt="" width="96" height="96" />
        {:else}
          <span class="crest">{label.slice(0, 1)}</span>
        {/if}
      </span>
      <span class="label">{label}</span>
    {:else}
      <b>{label}</b>
      {#if mark.direction}
        <span class="hint" data-direction={mark.direction > 0 ? 'up' : 'down'}>
          <span class="arrow-icon"><Arrow size="100%" strokeWidth={3} /></span>
          {#if dirWord}<span class="hint-word">{dirWord}</span>{/if}
        </span>
      {:else if mark.result === 'unknown'}
        <span class="hint na">
          <span class="hint-word">No data</span>
          <span class="hint-short">?</span>
        </span>
      {/if}
    {/if}

    {#if mark.result === 'match'}
      <span class="badge tick"><Check size="100%" strokeWidth={3.5} /></span>
    {:else if clue === 2 && mark.direction}
      <span class="badge dir-badge" data-direction={mark.direction > 0 ? 'up' : 'down'}>
        <Arrow size="100%" strokeWidth={3.25} />
      </span>
    {:else if mark.result === 'close' && !mark.direction}
      <span class="badge approx">≈</span>
    {:else if mark.result === 'unknown' && label && clue < 3}
      <span class="badge na-badge">?</span>
    {/if}
  </span>
</div>

<style>
  .tile {
    --tile-bg: linear-gradient(180deg, #281c42 0%, #1d1431 100%);
    --tile-border: rgb(236 228 248 / 16%);
    --tile-sheen: rgb(255 255 255 / 7%);
    --on-tile: var(--heading);
    --badge-bg: rgb(255 255 255 / 12%);
    --crest-bg: rgb(255 255 255 / 10%);
    --crest-ring: rgb(236 228 248 / 28%);
    position: relative;
    container-type: inline-size;
    aspect-ratio: 1;
    min-width: 0;
    border: 1.5px solid var(--tile-border);
    border-radius: var(--r-md);
    background: var(--tile-bg);
    box-shadow:
      inset 0 1px 0 var(--tile-sheen),
      0 2px 6px rgb(8 3 18 / 26%);
    color: var(--on-tile);
  }
  .match {
    --tile-bg: linear-gradient(180deg, #19874f 0%, #136b3e 100%);
    --tile-border: rgb(134 239 172 / 40%);
    --tile-sheen: rgb(255 255 255 / 22%);
    --on-tile: var(--title);
    --badge-bg: rgb(0 0 0 / 18%);
    --crest-bg: rgb(0 0 0 / 20%);
    --crest-ring: rgb(255 255 255 / 32%);
  }
  .close {
    --tile-bg: linear-gradient(180deg, #ebc03c 0%, #d49e1c 100%);
    --tile-border: rgb(254 240 138 / 55%);
    --tile-sheen: rgb(255 255 255 / 38%);
    --on-tile: #1a1205;
    --badge-bg: rgb(26 18 5 / 14%);
    --crest-bg: rgb(26 18 5 / 14%);
    --crest-ring: rgb(26 18 5 / 28%);
  }
  .unknown {
    --tile-bg:
      repeating-linear-gradient(-45deg, transparent 0 6px, rgb(236 228 248 / 5.5%) 6px 8px),
      rgb(34 23 56 / 56%);
    --tile-border: rgb(236 228 248 / 34%);
    --tile-sheen: transparent;
    --on-tile: #d8ccf0;
    border-style: dashed;
    box-shadow: none;
  }

  .face {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2xs);
    padding: 0.25rem;
    font: 600 0.8125rem/1.1 var(--font-body);
  }
  b {
    font: 700 1.4375rem/1 var(--font-display);
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.01em;
  }
  .missing {
    opacity: 0.78;
  }

  .picture {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 48%;
    aspect-ratio: 1;
    flex: none;
  }
  .picture img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .picture.portrait {
    border-radius: 50%;
    overflow: hidden;
    background: rgb(0 0 0 / 26%);
    box-shadow:
      inset 0 0 0 1.5px rgb(255 255 255 / 26%),
      0 2px 5px rgb(0 0 0 / 24%);
  }
  .picture.portrait img {
    object-fit: cover;
    object-position: top center;
    transform: scale(1.06);
  }
  .picture.logo img {
    filter: drop-shadow(0 1px 3px rgb(0 0 0 / 28%));
  }
  .picture.rank img {
    filter: drop-shadow(0 2px 4px rgb(0 0 0 / 34%));
  }

  .crest {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    border: 1.5px solid var(--crest-ring);
    border-radius: 50%;
    background: var(--crest-bg);
    color: var(--on-tile);
    font: 700 1.0625rem/1 var(--font-display);
    text-transform: uppercase;
  }

  .label {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    max-width: 100%;
    padding: 0 2px;
    overflow: hidden;
    font-size: var(--fs-small);
    line-height: 1.08;
    text-align: center;
    text-wrap: balance;
    overflow-wrap: break-word;
  }

  .hint {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-3xs);
    padding: 0.125rem 0.375rem;
    border-radius: var(--r-sm);
    background: var(--badge-bg);
    font: 700 0.6875rem/1.15 var(--font-body);
    letter-spacing: 0.01em;
    white-space: nowrap;
  }
  .hint.na {
    background: transparent;
    padding: 0;
    opacity: 0.82;
    font-weight: 600;
  }
  .hint-short {
    display: none;
  }
  .arrow-icon {
    display: inline-flex;
    width: 0.75rem;
    height: 0.75rem;
    flex: none;
  }

  .badge {
    position: absolute;
    top: 0.25rem;
    right: 0.25rem;
    display: grid;
    place-items: center;
    line-height: 1;
  }
  .tick {
    width: 0.875rem;
    height: 0.875rem;
    opacity: 0.9;
  }
  .approx {
    width: 1rem;
    height: 1rem;
    border-radius: var(--r-sm);
    background: var(--badge-bg);
    font: 700 0.75rem/1 var(--font-body);
  }
  .dir-badge {
    width: 1.125rem;
    height: 1.125rem;
    padding: 0.125rem;
    border-radius: var(--r-sm);
    background: var(--badge-bg);
  }
  .na-badge {
    width: 1rem;
    height: 1rem;
    border-radius: var(--r-sm);
    background: var(--badge-bg);
    font: 700 0.6875rem/1 var(--font-body);
  }

  /* Compact sizing for phones and small dialog example tiles. */
  @container (max-width: 72px) {
    .face {
      gap: var(--sp-3xs);
      padding: 0.125rem;
    }
    b {
      font-size: var(--fs-title);
    }
    .picture {
      height: 46%;
    }
    .crest {
      font-size: var(--fs-small);
    }
    .label {
      font-size: var(--fs-micro);
      line-height: 1.04;
    }
    .hint {
      padding: 0.125rem 0.25rem;
    }
    .hint-word {
      display: none;
    }
    .hint-short {
      display: inline;
      font-size: var(--fs-micro);
    }
    .arrow-icon {
      width: 0.8125rem;
      height: 0.8125rem;
    }
    .badge {
      top: 0.125rem;
      right: 0.125rem;
    }
    .tick {
      width: 0.6875rem;
      height: 0.6875rem;
    }
    .approx,
    .na-badge {
      width: 0.8125rem;
      height: 0.8125rem;
      font-size: var(--fs-micro);
    }
    .dir-badge {
      width: 0.9375rem;
      height: 0.9375rem;
      padding: 0.0625rem;
    }
  }

  /* The newest guess turns over one square at a time. */
  @media (prefers-reduced-motion: no-preference) {
    :global(.reveal) .tile {
      animation: turn 0.5s ease calc(var(--i) * 0.2s) both;
    }
    :global(.reveal) .face {
      animation: show 0.5s calc(var(--i) * 0.2s) both;
    }
  }
  @keyframes turn {
    0% {
      background: var(--surface);
      border-color: rgb(236 228 248 / 45%);
      border-style: solid;
      box-shadow: none;
    }
    49% {
      transform: perspective(520px) rotateX(90deg);
      background: var(--surface);
      border-color: rgb(236 228 248 / 45%);
      border-style: solid;
      box-shadow: none;
    }
    50% {
      transform: perspective(520px) rotateX(90deg);
      background: var(--tile-bg);
      border-color: var(--tile-border);
    }
  }
  @keyframes show {
    0%,
    49% {
      opacity: 0;
    }
    50%,
    100% {
      opacity: 1;
    }
  }
</style>
