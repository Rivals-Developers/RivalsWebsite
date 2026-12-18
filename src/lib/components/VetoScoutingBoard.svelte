<script lang="ts">
  import { Shield, Swords } from 'lucide-svelte'
  import type { VetoSnapshot, vetoView } from '$lib/matches/veto'
  import { SIDE_LABEL, teamAbbreviation, type VetoTeam } from './vetoPresentation'

  let {
    snap,
    v,
    teams,
    art,
    scenes,
    plans,
    busy,
    revealedMaps,
    sideMap,
    focusMap,
    focusChosen,
    inspect,
    mapButtons = $bindable(),
  }: {
    snap: VetoSnapshot
    v: ReturnType<typeof vetoView>
    teams: VetoTeam[]
    plans: Record<string, string | null>
    art: Record<string, string | null>
    scenes: Record<string, string>
    busy: boolean
    revealedMaps: ReadonlySet<string>
    sideMap: string | null
    /** The map the strip and dossier are showing; the tray acts on it. */
    focusMap: string
    /** The captain chose focusMap; otherwise it is only the default preview. */
    focusChosen: boolean
    inspect: (map: string) => void
    mapButtons: Record<string, HTMLButtonElement | undefined>
  } = $props()

  // Orient each radar with defender spawn at the top and attacker spawn at the bottom.
  const radarRotation: Record<string, number> = { Ascent: 90, Haven: 90, Split: 90, Icebox: -90 }

  let mapGrid: HTMLUListElement
  const actionsByMap = $derived(
    new Map(v.actions.filter((a) => a.kind !== 'side').map((a) => [a.map, a]))
  )
  const sidesByMap = $derived(
    new Map(v.actions.filter((a) => a.kind === 'side').map((a) => [a.map, a]))
  )

  function navigateMaps(event: KeyboardEvent, index: number) {
    if (
      !event.key.startsWith('Arrow') ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      busy ||
      sideMap
    )
      return
    const columns =
      event.key === 'ArrowUp' || event.key === 'ArrowDown'
        ? getComputedStyle(mapGrid).gridTemplateColumns.split(' ').length
        : 0
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -columns,
      ArrowDown: columns,
    }
    const offset = offsets[event.key]
    if (offset === undefined) return
    event.preventDefault()
    const map = snap.pool[index + offset]
    if (!map) return
    inspect(map)
    mapButtons[map]?.focus()
  }
</script>

{#snippet mapPool(history = false)}
  <div class="scouting-pool">
    {#if !history}
      <p class="vp-sr" id="vp-map-keys">
        Use the arrow keys to preview maps. Press Tab to move on.
      </p>
      <p class="vp-sr" aria-live="polite" aria-atomic="true">Viewing {focusMap}</p>
    {/if}
    <ul
      class="scouting-maps"
      aria-label="Map pool"
      bind:this={mapGrid}
      style:--map-columns={snap.pool.length}
    >
      {#each snap.pool as map, index (map)}
        {@const action = actionsByMap.get(map)}
        {@const actor = teams.find((team) => team.id === action?.teamId)}
        {@const startingSide = sidesByMap.get(map)}
        {@const sidePicker = teams.find((team) => team.id === startingSide?.teamId)}
        {@const logo = action?.kind !== 'decider' ? actor?.logo : null}
        {@const bannedArt = action?.kind === 'ban' ? art[map] : null}
        <li>
          {#snippet mapResult()}
            {#if art[map]}
              <img
                class="scouting-map-art"
                src={art[map]}
                alt=""
                loading={history ? 'lazy' : undefined}
                fetchpriority="low"
              />
            {/if}
            {#if bannedArt || logo}
              <span
                class="scouting-result-art"
                class:scouting-art-reveal={revealedMaps.has(map)}
                aria-hidden="true"
              >
                {#if bannedArt}
                  <img
                    class="scouting-ban-art"
                    src={bannedArt}
                    alt=""
                    loading={history ? 'lazy' : undefined}
                  />
                {/if}
                {#if logo}
                  <span class="scouting-team-art"><img src={logo} alt="" /></span>
                {/if}
              </span>
            {/if}
            <span class="scouting-map-name" class:scouting-map-banned={bannedArt}>{map}</span>
            {#if action?.kind === 'decider'}
              <small>Decider</small>
            {:else if action && actor}
              <small class="scouting-map-result">
                <span>{action.kind === 'ban' ? 'Banned' : 'Picked'}</span>
                <span>by {teamAbbreviation(actor.name, actor.tag)}</span>
              </small>
            {/if}
            {#if startingSide?.side && sidePicker}
              <small class="scouting-map-result scouting-map-side">
                <span class="vp-sr">{sidePicker.name} starts on</span>
                <span class="scouting-side-label">
                  {#if startingSide.side === 'Attacker'}
                    <Swords size={12} aria-hidden="true" />
                  {:else}
                    <Shield size={12} aria-hidden="true" />
                  {/if}
                  {SIDE_LABEL[startingSide.side]}
                </span>
                <span aria-hidden="true"
                  >picked by {teamAbbreviation(sidePicker.name, sidePicker.tag)}</span
                >
              </small>
            {/if}
          {/snippet}
          {#if history}
            <div class="scouting-map">{@render mapResult()}</div>
          {:else}
            <button
              type="button"
              class="scouting-map"
              bind:this={mapButtons[map]}
              tabindex={focusMap === map ? 0 : -1}
              aria-pressed={focusChosen && focusMap === map}
              aria-controls="vp-map-dossier"
              aria-describedby="vp-map-keys"
              disabled={!!sideMap}
              aria-disabled={busy || undefined}
              onclick={() => inspect(map)}
              onkeydown={(event) => navigateMaps(event, index)}
            >
              {@render mapResult()}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
{/snippet}

<div class="scouting-board">
  {#if v.done}
    <details class="scouting-history">
      <summary>All maps</summary>
      {@render mapPool(true)}
    </details>
  {:else}
    {@render mapPool()}
    {@const unchosen = !focusChosen && v.current?.kind !== 'side'}
    <div class="arena" class:arena-empty={unchosen} id="vp-map-dossier">
      {#if unchosen}
        <h4>Pick a map</h4>
        <p class="arena-hint">
          Choose one from the pool to {v.current?.kind === 'ban' ? 'ban' : 'pick'}.
        </p>
      {:else}
        <h4>{focusMap}</h4>
        {#key focusMap}
          {@const scene = scenes[focusMap] ?? art[focusMap]}
          {#if scene}<img class="arena-scene" src={scene} alt="" fetchpriority="high" />{/if}
          {#if plans[focusMap]}
            <div class="arena-plan">
              <img
                src={plans[focusMap]}
                alt={`${focusMap} map layout`}
                style:rotate={`${radarRotation[focusMap] ?? 0}deg`}
              />
            </div>
          {/if}
        {/key}
      {/if}
    </div>
  {/if}
</div>

<style>
  .scouting-board {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 0.75rem;
    align-items: stretch;
  }

  .scouting-history summary {
    width: fit-content;
    padding-block: 0.75rem;
    color: var(--text);
    cursor: pointer;
  }
  .scouting-maps {
    display: grid;
    grid-template-columns: repeat(var(--map-columns), minmax(0, 1fr));
    gap: 0.5rem;
    list-style: none;
  }
  .scouting-map {
    isolation: isolate;
    position: relative;
    display: grid;
    align-content: end;
    background: var(--background);
    text-align: start;
    color: var(--text);
    width: 100%;
    height: 100%;
    border: 1px solid var(--vp-line-strong);
    border-radius: var(--vp-radius);
    font-weight: 700;
    line-height: 1.15;
    overflow-wrap: anywhere;
    min-height: clamp(6rem, 10cqi, 8rem);
    padding: 0.6rem;
  }
  button.scouting-map:enabled {
    cursor: pointer;
  }
  /* Map names as the compare page's map tiles set them */
  .scouting-map-name {
    font-family: 'Nippo', sans-serif;
    font-weight: 800;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    /* a map name never splits mid-word; narrow cards shrink it instead */
    overflow-wrap: normal;
  }
  .scouting-map small {
    color: var(--heading);
    font-size: 0.75rem;
    font-weight: 500;
  }
  .scouting-map-result {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.125rem 0.375rem;
  }
  .scouting-map .scouting-map-side {
    flex-direction: column;
    align-items: flex-start;
    margin-top: 0.25rem;
    font-weight: 700;
  }
  .scouting-side-label {
    display: inline-flex;
    align-items: center;
    gap: 0.1875rem;
    white-space: nowrap;
  }
  .scouting-result-art,
  .scouting-team-art {
    position: absolute;
    inset: 0;
    border-radius: inherit;
  }
  .scouting-result-art {
    z-index: -2;
    pointer-events: none;
  }
  .scouting-team-art {
    overflow: hidden;
  }
  /* the acting team's crest, merged into the map art on the side away from the text,
     under the scrim so the labels never sit on a hard edge */
  .scouting-team-art img {
    position: absolute;
    inset: 0 0 0 auto;
    inline-size: 60%;
    block-size: 100%;
    object-fit: cover;
    object-position: center top;
    mask-image: linear-gradient(to left, #000 65%, transparent);
  }
  @media (prefers-reduced-motion: no-preference) {
    .scouting-art-reveal .scouting-ban-art {
      animation: scouting-art-in 170ms cubic-bezier(0.23, 1, 0.32, 1) both;
    }
    .scouting-art-reveal .scouting-team-art {
      animation: scouting-art-in 200ms cubic-bezier(0.23, 1, 0.32, 1) both;
    }
    .scouting-art-reveal .scouting-ban-art + .scouting-team-art {
      animation-delay: 40ms;
    }
  }
  @keyframes scouting-art-in {
    from {
      opacity: 0;
    }
  }
  .scouting-map-art,
  .scouting-ban-art {
    position: absolute;
    inset: 0;
    height: 100%;
    width: 100%;
    object-fit: cover;
    border-radius: inherit;
  }
  .scouting-map-art {
    z-index: -3;
  }
  .scouting-map::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: linear-gradient(
      to top,
      var(--vp-scrim) 13%,
      var(--vp-scrim-mid) 55%,
      transparent 100%
    );
  }
  /* picked: a shorter scrim that only backs the text, so the crest reads at full strength */
  .scouting-map:has(.scouting-team-art):not(:has(.scouting-ban-art))::after {
    background: linear-gradient(to top, var(--vp-scrim), transparent 45%);
  }
  .scouting-map:has(.scouting-team-art):not(:has(.scouting-ban-art)) > * {
    text-shadow:
      0 1px 3px #000,
      0 0 8px #000;
  }
  .scouting-ban-art {
    background: var(--background);
    filter: grayscale(1) brightness(0.62);
  }
  /* banned: the banning team's crest dims and the map name is struck */
  .scouting-ban-art + .scouting-team-art img {
    inline-size: 62%;
    opacity: 1;
    filter: grayscale(0.7) brightness(0.8);
  }
  .scouting-map[aria-pressed='true'] {
    outline: 2px solid var(--heading);
    outline-offset: 2px;
  }
  .scouting-map[aria-pressed='true'] .scouting-map-name {
    text-decoration: underline;
    text-decoration-thickness: 2px;
    text-underline-offset: 0.15em;
  }
  /* after the pressed underline so a viewed banned map stays struck */
  .scouting-map .scouting-map-name.scouting-map-banned {
    text-decoration: line-through;
    text-decoration-thickness: 2px;
    color: var(--text-muted);
  }
  .scouting-map:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
  @container (max-width: 24rem) {
    .scouting-side-label :global(svg) {
      display: none;
    }
  }

  @container (max-width: 24rem) {
    .scouting-map {
      font-size: 0.75rem;
    }
    .scouting-map-name {
      font-size: 0.68rem;
      letter-spacing: 0;
    }
  }

  .arena {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    display: flex;
    align-items: end;
    min-height: clamp(13rem, 23cqi, 19rem);
    padding: clamp(1rem, 2.4cqi, 2rem);
    border-radius: 0.6rem;
    background: var(--vp-raised);
  }
  .arena-scene,
  .arena::before {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    z-index: -2;
  }
  .arena::before {
    content: '';
    z-index: -1;
    background:
      linear-gradient(0deg, #151323eb, transparent 72%),
      linear-gradient(270deg, #211e3080, transparent 50%);
  }
  .arena h4 {
    color: white;
    font: 700 clamp(3rem, 7.4cqi, 6rem)/0.92 var(--display, 'Nippo', sans-serif);
    letter-spacing: -0.055em;
    text-transform: uppercase;
  }
  .arena-empty {
    flex-direction: column;
    align-items: flex-start;
    justify-content: end;
    border: 1px dashed var(--vp-line-strong);
  }
  .arena-empty::before {
    content: none;
  }
  .arena-empty h4 {
    color: var(--text-muted);
  }
  .arena-hint {
    margin: 0.5rem 0 0;
    color: var(--text);
    font-size: 0.875rem;
    font-weight: 600;
  }
  .arena-plan {
    position: absolute;
    right: 3%;
    top: 9%;
    width: 27%;
    height: 76%;
    display: grid;
    place-items: center;
    container-type: size;
  }
  .arena-plan img {
    width: min(100cqw, 100cqh);
    aspect-ratio: 1;
    object-fit: contain;
    filter: drop-shadow(0 2px 5px #151323);
  }
  .scouting-board > .scouting-pool {
    grid-row: 2;
  }
  .scouting-pool,
  .scouting-history {
    grid-column: 1 / -1;
  }
  @container (max-width: 43rem) {
    .arena {
      min-height: 10rem;
    }
    .scouting-maps {
      grid-template-columns: repeat(auto-fit, minmax(min(6.2rem, 100%), 1fr));
    }
  }

  @media (max-width: 640px),
    (max-width: 60rem) and (max-height: 28rem) and (orientation: landscape) {
    .scouting-board > .scouting-pool {
      grid-row: auto;
    }
    .scouting-board > .scouting-pool .scouting-maps {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .scouting-board > .scouting-pool .scouting-map:has(.scouting-team-art) {
      min-height: 8rem;
    }
    /* narrow cards: the crest moves to the top and fades into the map, clear of the labels */
    .scouting-team-art img,
    .scouting-ban-art + .scouting-team-art img {
      inset: 0 0 auto;
      inline-size: 100%;
      block-size: 50%;
      mask-image: linear-gradient(to bottom, #000 60%, transparent);
    }
    .scouting-board > .scouting-pool .scouting-map {
      min-height: 3.5rem;
      padding: 0.375rem;
    }
    .arena {
      min-height: 5rem;
      padding: 0.75rem;
    }
    .arena h4 {
      font-size: 2rem;
    }
    .arena-plan {
      top: 0;
      width: 33%;
      height: 100%;
    }
  }

  @media (max-width: 60rem) and (max-height: 28rem) and (orientation: landscape) {
    .scouting-board > .scouting-pool .scouting-maps {
      grid-template-columns: repeat(auto-fit, minmax(min(4.5rem, 100%), 1fr));
    }
  }

  @media (forced-colors: active) {
    .scouting-map[aria-pressed='true'] {
      outline-color: Highlight;
    }
  }
</style>
