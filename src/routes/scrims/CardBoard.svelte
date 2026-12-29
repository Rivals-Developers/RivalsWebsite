<!--
  The scrim board: open requests as day-grouped cards with filters. Shared by signed-out visitors
  (read-only, sign in to offer) and captains, who also get a composer above and a desk beside it.
-->
<script lang="ts">
  import { scrollFade } from '#lib/attachments/scroll-fade.ts'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { Crosshair } from '@lucide/svelte'
  import { resolve } from '$app/paths'
  import { onMount, tick, type Snippet } from 'svelte'
  import HowScrimsWork from './HowScrimsWork.svelte'
  import ScrimCard from './ScrimCard.svelte'
  import type { Board } from './board.svelte'
  import {
    bookableStarts,
    fitWithMine,
    sameLeagueTeam,
    type Offer,
    type ScrimRequest,
  } from '#lib/scrims/rules.ts'
  import { MAX_OPEN_REQUESTS } from '#lib/scrims/input.ts'
  import { ctHour, fmtDay, fmtTime, type Art } from '#lib/scrims/format.ts'

  let {
    requests,
    now,
    board = null,
    signedIn,
    sentByRequest,
    initialRequestId = null,
    art = {},
    composer,
    desk,
    deskBadge = null,
    onOffer,
    onWithdrawOffer,
    onWithdrawMine,
  }: {
    requests: ScrimRequest[]
    now: Date
    board?: Board | null
    signedIn: boolean
    sentByRequest?: Map<string, Offer>
    initialRequestId?: string | null
    art?: Art
    composer?: Snippet
    /** The My scrims panel; `go` switches to another tab, for its empty-state buttons. */
    desk?: Snippet<[go: (view: 'browse' | 'post') => void]>
    /** The My scrims tab's count; `alert` when something there needs an answer. */
    deskBadge?: { n: number; alert: boolean } | null
    onOffer?: (request: ScrimRequest, when: Date, blocks: number) => void | Promise<void>
    onWithdrawOffer?: (request: ScrimRequest, offer: Offer) => void
    onWithdrawMine?: (request: ScrimRequest) => void
  } = $props()

  const me = $derived(board?.board.me.id)
  const myWindows = $derived(board ? board.mine.filter((r) => r.window_end > now) : [])
  const hourOf = (d: Date) => Math.floor(ctHour(d))
  const hourLabel = (h: number) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`

  // Each request with its upcoming starts and, for a captain, the first start inside their own windows.
  const rows = $derived(
    requests
      .map((r) => {
        const starts = bookableStarts(r, now)
        // Mine to change: my own post, or my team's when I captain or manage it.
        const own = r.team.id === me && r.manage !== false
        // My team's post that I can only look at: teammates can't offer on it either.
        const teammate = !own && !!board && sameLeagueTeam(r.team, board.board.me)
        const fits = board && !own && !teammate ? fitWithMine(myWindows, r, now) : []
        const fitsFrom = starts.find((d) => fits.some((f) => d >= f.start && d < f.end)) ?? null
        return { r, starts, own, teammate, fitsFrom, live: r.window_start <= now }
      })
      .filter((row) => row.starts.length || row.own || row.teammate)
      .sort((a, b) => +a.r.window_start - +b.r.window_start)
  )

  type View = 'browse' | 'post' | 'mine'
  let view = $state<View>('browse')
  const tabEls: Partial<Record<View, HTMLButtonElement>> = $state({})
  const views = $derived<View[]>(
    composer ? (desk ? ['browse', 'post', 'mine'] : ['browse', 'post']) : ['browse']
  )
  const activeView = $derived(views.includes(view) ? view : 'browse')

  function select(next: View, focusTab = false) {
    view = next
    if (focusTab) tabEls[next]?.focus()
  }

  /** "Review offers" on your own card: open My scrims at the incoming offers. */
  async function showInbox() {
    view = 'mine'
    await tick()
    const inbox = document.getElementById('scrim-inbox')
    inbox?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    inbox?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true })
  }

  function onTabKeydown(event: KeyboardEvent) {
    if (
      event.key !== 'ArrowLeft' &&
      event.key !== 'ArrowRight' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    event.preventDefault()
    const at = views.indexOf(activeView)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? views.length - 1
          : (at + (event.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length
    select(views[next]!, true)
  }

  let day = $state('all')
  let time = $state('all')
  let map = $state('all')
  let format = $state('all')
  let query = $state('')
  let onlyLive = $state(false)
  let onlyFits = $state(false)
  // Only meaningful once you have a posted time to compare against.
  const fitsOn = $derived(onlyFits && myWindows.length > 0)

  const days = $derived([...new Set(rows.map((x) => fmtDay(x.r.window_start)))])
  const hours = $derived(
    [...new Set(rows.flatMap((x) => x.starts.map(hourOf)))].sort((a, b) => a - b)
  )
  const mapNames = $derived([...new Set(rows.flatMap((x) => x.r.maps))].sort())
  const formats = $derived([...new Set(rows.map((x) => x.r.map_count))].sort((a, b) => a - b))
  const today = $derived(fmtDay(now))

  const shown = $derived.by(() => {
    const q = query.trim().toLowerCase()
    return rows.filter(
      ({ r, starts, fitsFrom, live }) =>
        (day === 'all' || fmtDay(r.window_start) === day) &&
        (time === 'all' || starts.some((d) => hourOf(d) === +time)) &&
        (map === 'all' || !r.maps.length || r.maps.includes(map)) &&
        (format === 'all' || r.map_count === +format) &&
        (!onlyLive || live) &&
        (!fitsOn || fitsFrom) &&
        (!q || `${r.team.name} ${r.maps.join(' ')}`.toLowerCase().includes(q))
    )
  })
  const groups = $derived.by(() => {
    const out: { key: string; rows: typeof shown }[] = []
    for (const row of shown) {
      const key = fmtDay(row.r.window_start)
      const last = out.at(-1)
      if (last?.key === key) last.rows.push(row)
      else out.push({ key, rows: [row] })
    }
    return out
  })
  const filtered = $derived(
    day !== 'all' ||
      time !== 'all' ||
      map !== 'all' ||
      format !== 'all' ||
      query ||
      onlyLive ||
      fitsOn
  )
  /** Phones only: everything but search sits behind one button, so the board starts higher. */
  let filtersOpen = $state(false)
  const activeFilters = $derived(
    [day, time, map, format].filter((v) => v !== 'all').length + +onlyLive + +fitsOn
  )
  const openCount = $derived(rows.filter((x) => !x.own && !x.teammate).length)
  const liveCount = $derived(rows.filter((x) => x.live).length)
  const todayCount = $derived(rows.filter((x) => fmtDay(x.r.window_start) === today).length)
  // A quiet today: nothing posted for it, but later days have windows. Shown as an empty Today
  // row on top so the board still says what day it is and when the next window is.
  const quietToday = $derived(!filtered && todayCount === 0 && shown.length > 0)
  const nextOpen = $derived(shown[0]?.r.window_start ?? null)

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const summary = $derived(
    [
      plural(openCount, 'open window'),
      liveCount && `${liveCount} live now`,
      todayCount && `${todayCount} today`,
      filtered && `showing ${shown.length}`,
    ]
      .filter(Boolean)
      .join(', ')
  )

  function reset() {
    day = time = map = format = 'all'
    query = ''
    onlyLive = onlyFits = false
  }

  // ?request=<id> from a sign-in return or a Discord link: scroll to the card and ring it.
  let target = $state<string | null>(null)
  onMount(async () => {
    if (!initialRequestId || !rows.some((x) => x.r.id === initialRequestId)) return
    target = initialRequestId
    await tick()
    document
      .querySelector(`[data-request-id="${CSS.escape(initialRequestId)}"]`)
      ?.scrollIntoView({ block: 'center' })
  })
</script>

<div class="proto board">
  <PageHeading
    title="Scrim finder"
    subtitle={activeView === 'post'
      ? 'Pick the maps you want to play (an hour each) and place your block on the calendar. Times are Central.'
      : 'Open windows from league teams. Pick a start time and how many hours you want. Each offer opens a private Discord thread. Times are Central.'}
  >
    {#snippet titleAside()}<HowScrimsWork />{/snippet}
    {#snippet actions()}
      {#if !signedIn}
        <a class="btn btn-sm btn-primary" href="{resolve('/auth/login')}?returnTo=%2Fscrims"
          >Sign in</a
        >
      {/if}
    {/snippet}
  </PageHeading>

  {#if composer}
    <div
      {@attach scrollFade}
      class="seg-tabs view-tabs"
      role="tablist"
      aria-label="Scrim finder views"
    >
      <button
        bind:this={tabEls.browse}
        id="scrim-tab-browse"
        type="button"
        role="tab"
        class="seg-tab view-tab"
        aria-selected={activeView === 'browse'}
        aria-controls="scrim-panel-browse"
        tabindex={activeView === 'browse' ? 0 : -1}
        onclick={() => (view = 'browse')}
        onkeydown={onTabKeydown}
      >
        Looking for a scrim
        {#if openCount > 0}<span class="seg-tab-count">{openCount}</span>{/if}
      </button>
      <button
        bind:this={tabEls.post}
        id="scrim-tab-post"
        type="button"
        role="tab"
        class="seg-tab view-tab"
        aria-selected={activeView === 'post'}
        aria-controls="scrim-panel-post"
        tabindex={activeView === 'post' ? 0 : -1}
        onclick={() => (view = 'post')}
        onkeydown={onTabKeydown}
      >
        Post your time
        <span class="seg-tab-count">{myWindows.length}/{MAX_OPEN_REQUESTS}</span>
      </button>
      {#if desk}
        <button
          bind:this={tabEls.mine}
          id="scrim-tab-mine"
          type="button"
          role="tab"
          class="seg-tab view-tab"
          aria-selected={activeView === 'mine'}
          aria-controls="scrim-panel-mine"
          tabindex={activeView === 'mine' ? 0 : -1}
          onclick={() => (view = 'mine')}
          onkeydown={onTabKeydown}
        >
          My scrims
          {#if deskBadge?.n}<span class={['seg-tab-count', { 'is-alert': deskBadge.alert }]}
              >{deskBadge.n}<span class="sr-only">
                {deskBadge.alert ? 'offers waiting' : 'booked'}</span
              ></span
            >{/if}
        </button>
      {/if}
    </div>
  {/if}

  {#if activeView === 'post' && composer}
    <div id="scrim-panel-post" class="post-view" role="tabpanel" aria-labelledby="scrim-tab-post">
      {@render composer()}
    </div>
  {:else if activeView === 'mine' && desk}
    <div id="scrim-panel-mine" class="mine-view" role="tabpanel" aria-labelledby="scrim-tab-mine">
      {@render desk((next) => (view = next))}
    </div>
  {:else}
    <div
      id="scrim-panel-browse"
      class="layout"
      role={composer ? 'tabpanel' : undefined}
      aria-labelledby={composer ? 'scrim-tab-browse' : undefined}
    >
      <aside class="filters" aria-label="Filters">
        {#if filtered}<button type="button" class="reset" onclick={reset}>Reset filters</button
          >{/if}
        <input type="search" aria-label="Search" placeholder="Team or map" bind:value={query} />
        <button
          type="button"
          class="filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls="scrim-filters"
          onclick={() => (filtersOpen = !filtersOpen)}
          >Filters{activeFilters ? ` · ${activeFilters} on` : ''}</button
        >
        <div id="scrim-filters" class={['filter-fields', { open: filtersOpen }]}>
          <!-- The site's own dropdown, as on the admin and player pages. -->
          <div class="filter-field" aria-label="Day">
            <CustomSelect
              compact
              bind:value={day}
              options={[
                { value: 'all', label: 'All days' },
                ...days.map((d) => ({ value: d, label: d === today ? `Today (${d})` : d })),
              ]}
            />
          </div>
          <div class="filter-field" aria-label="Start time (CT)">
            <CustomSelect
              compact
              bind:value={time}
              options={[
                { value: 'all', label: 'Any start time' },
                ...hours.map((h) => ({ value: String(h), label: hourLabel(h) })),
              ]}
            />
          </div>
          <div class="filter-field" aria-label="Map">
            <CustomSelect
              compact
              searchable={false}
              bind:value={map}
              options={[
                { value: 'all', label: 'Any map' },
                ...mapNames.map((m) => ({ value: m, label: m })),
              ]}
            />
          </div>
          <div class="filter-field" aria-label="Format">
            <CustomSelect
              compact
              bind:value={format}
              options={[
                { value: 'all', label: 'Any length' },
                ...formats.map((n) => ({
                  value: String(n),
                  label: `${n} ${n === 1 ? 'map' : 'maps'}`,
                })),
              ]}
            />
          </div>
          <label class="check"><input type="checkbox" bind:checked={onlyLive} />Happening now</label
          >
          {#if board}
            <label class="check" class:off={!myWindows.length}
              ><input
                type="checkbox"
                bind:checked={onlyFits}
                disabled={!myWindows.length}
                aria-describedby="fits-hint"
              />Overlaps your posted times</label
            >
            <p id="fits-hint" class="check-hint">
              {myWindows.length
                ? 'Only posts that overlap a time you’ve posted.'
                : 'Post a time first to compare against it.'}
            </p>
          {/if}
        </div>
      </aside>

      <main class="list">
        <p class="count" aria-live="polite">{summary}</p>
        {#if quietToday}
          <section class="group">
            <h2 class="feed-day is-today">
              <span class="feed-day-today">Today</span>{today}
              <span class="feed-day-n">0 open</span>
            </h2>
            <p class="quiet-day">
              <span>Nothing posted for today yet.</span>
              {#if nextOpen}<span class="quiet-next"
                  >Next open: {fmtDay(nextOpen)}, {fmtTime(nextOpen)} CT</span
                >{/if}
            </p>
          </section>
        {/if}
        {#each groups as g (g.key)}
          <section class="group">
            <h2 class={['feed-day', { 'is-today': g.key === today }]}>
              {#if g.key === today}<span class="feed-day-today">Today</span>{/if}{g.key}
              <span class="feed-day-n">{g.rows.length} open</span>
            </h2>
            {#each g.rows as { r, starts, own, teammate, fitsFrom } (r.id)}
              <ScrimCard
                {r}
                {art}
                {now}
                {starts}
                {fitsFrom}
                {board}
                {signedIn}
                {own}
                {teammate}
                offered={sentByRequest?.get(r.id) ?? null}
                target={target === r.id}
                {onOffer}
                {onWithdrawOffer}
                {onWithdrawMine}
                onReviewOffers={desk ? showInbox : undefined}
              />
            {/each}
          </section>
        {:else}
          {#if fitsOn}
            <EmptyState
              size="sm"
              title="Nothing overlaps the times you’ve posted"
              text="{plural(rows.length - shown.length, 'window')} hidden by this filter."
            >
              {#snippet actions()}
                <button type="button" onclick={() => (onlyFits = false)}>Show all posts</button>
              {/snippet}
            </EmptyState>
          {:else if filtered}
            <EmptyState
              size="sm"
              title="No windows match those filters"
              text="{plural(rows.length, 'open window')} {rows.length === 1
                ? 'is'
                : 'are'} hidden by your filters."
            >
              {#snippet actions()}
                {#if query}<button type="button" onclick={() => (query = '')}>Clear search</button
                  >{/if}
                {#if day !== 'all'}<button type="button" onclick={() => (day = 'all')}
                    >Clear day</button
                  >{/if}
                {#if time !== 'all'}<button type="button" onclick={() => (time = 'all')}
                    >Clear time</button
                  >{/if}
                {#if map !== 'all'}<button type="button" onclick={() => (map = 'all')}
                    >Clear map</button
                  >{/if}
                {#if format !== 'all'}<button type="button" onclick={() => (format = 'all')}
                    >Clear length</button
                  >{/if}
                {#if onlyLive}<button type="button" onclick={() => (onlyLive = false)}
                    >Show all times</button
                  >{/if}
              {/snippet}
            </EmptyState>
          {:else}
            <EmptyState icon={Crosshair} title="The board is clear" mark="No scrims">
              {#if composer}
                <p>No team has posted an open window yet. Post yours and it shows up here.</p>
              {:else if !signedIn}
                <p>No team has posted an open window yet. Captains can sign in to post one.</p>
              {:else}
                <p>No team has posted an open window yet. Check back later.</p>
              {/if}
              {#snippet actions()}
                {#if composer}
                  <button type="button" class="is-primary" onclick={() => (view = 'post')}
                    >Post your time</button
                  >
                {:else if !signedIn}
                  <a class="is-primary" href="{resolve('/auth/login')}?returnTo=%2Fscrims"
                    >Sign in</a
                  >
                {/if}
              {/snippet}
            </EmptyState>
          {/if}
        {/each}
      </main>
    </div>
  {/if}
</div>

<style>
  .board {
    flex: 1;
    min-width: 0;
  }
  a:focus-visible,
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }

  .view-tabs {
    margin-bottom: 1rem;
  }
  .post-view {
    min-width: 0;
  }

  .layout {
    display: grid;
    grid-template-columns: 220px minmax(0, 1fr);
    gap: var(--sp-lg);
    align-items: start;
  }
  /* My scrims: the desk's boxes share the page width, side by side when there's room and stacked
     full-width when not. auto-fit, so a lone box (no bookings yet) spans the whole page. */
  .mine-view {
    width: 100%;
  }
  .mine-view :global(.rc-desk) {
    position: static;
    display: grid;
    width: 100%;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr));
    align-items: stretch;
    max-height: none;
    overflow: visible;
  }
  /* Your scrims and the offers box are one size; anything longer scrolls inside its box. */
  .mine-view :global(.rc-desk > .rc-box) {
    height: min(70vh, 36rem);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-color: var(--line-strong) transparent;
  }
  /* Stacked on a narrow screen, a short box shrinks to its content instead. */
  @media (max-width: 900px) {
    .mine-view :global(.rc-desk > .rc-box) {
      height: auto;
      max-height: 70vh;
    }
  }
  .filters {
    color-scheme: dark;
    position: sticky;
    top: 4.5rem;
    display: flex;
    flex-direction: column;
    gap: var(--sp-md);
    padding: 14px;
    border: 1px solid var(--scrim-border);
    border-radius: var(--scrim-radius);
    background: var(--scrim-panel);
  }
  .filter-fields {
    display: contents;
  }
  .filters-toggle {
    display: none;
    min-height: 44px;
    padding: 0 var(--sp-lg);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-md);
    background: none;
    color: var(--heading);
    font-size: var(--fs-body);
    font-weight: 600;
    cursor: pointer;
  }
  .reset {
    align-self: flex-start;
    padding: 2px;
    border: 0;
    background: none;
    color: var(--scrim-muted);
    font-size: var(--fs-small);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .reset:hover {
    color: #fff;
  }
  .filters input:not([type='checkbox']) {
    width: 100%;
    min-height: 40px;
    font-size: max(0.9375rem, 1em);
    font-weight: 600;
    color: var(--heading);
  }
  .filters input::placeholder {
    color: var(--scrim-muted);
  }
  .check {
    display: flex;
    align-items: center;
    gap: var(--sp-sm);
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--text-muted);
    cursor: pointer;
  }
  .check.off {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .check-hint {
    margin: -4px 0 0 24px;
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .check input {
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    appearance: auto;
    background: none;
    accent-color: var(--teal);
  }

  .list {
    min-width: 0;
  }
  .count {
    margin: 0 2px 6px;
    font-size: var(--fs-body);
    color: var(--scrim-muted);
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: var(--sp-sm);
    margin-bottom: 22px;
  }
  .quiet-day {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--sp-xs) var(--sp-lg);
    margin: 0;
    padding: 12px 16px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--scrim-radius);
    font-size: var(--scrim-text-sm);
    color: var(--text-muted);
  }
  .quiet-next {
    font-weight: 600;
    color: var(--teal-text);
  }

  @media (max-width: 900px) {
    .view-tabs {
      display: grid;
      grid-auto-columns: auto;
      grid-auto-flow: column;
      width: 100%;
    }
    .view-tab {
      justify-content: center;
      padding-inline: var(--sp-sm);
    }
    .layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .filters {
      position: static;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--sp-sm);
      padding: 0;
      border: 0;
      background: none;
    }
    .filters-toggle {
      display: block;
    }
    .filter-fields {
      display: none;
      grid-column: 1 / -1;
      grid-template-columns: 1fr 1fr;
      gap: var(--sp-md);
    }
    .filter-fields.open {
      display: grid;
    }
    .filters input[type='search'] {
      min-height: 44px;
    }
    .reset {
      grid-column: 1 / -1;
      grid-row: 2;
    }
    .filter-fields .check,
    .check-hint {
      grid-column: 1 / -1;
    }
  }
</style>
