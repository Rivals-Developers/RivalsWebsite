<!--
  Captain's composer: pick maps (or Any map as a wildcard, an hour each) to size a scrim block,
  hover the 7-day calendar to preview a ghost block, click to place it, then post. Calendar rows are
  hours; the "Start at" minutes shift every row, so a block can start at :15, :30 or :45.
  Capacity is the 3-open cap, so the calendar stops you before the server would.
-->
<script lang="ts">
  import { Clock, MessageSquare, Minus, Plus, X } from '@lucide/svelte'
  import { parseCentralDateTime } from '#lib/central-time.ts'
  import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
  import {
    CALENDAR_HOURS,
    CALENDAR_START_HOUR,
    CALENDAR_FOCUS_HOUR,
    MAX_BLOCK_MAPS,
    START_MINUTES,
    calendarDays,
    centralTodayIso,
    clipToDayTrack,
    formatHourRange,
    formatHourShort,
    formatMapsSummary,
    nowTrackRow,
    resolveGhostPlacement,
    slotDate,
    toPostMaps,
    type PlacedBlock,
  } from '#lib/scrims/composer.ts'
  import { fmtDay, fmtWindow, formatLabel } from '#lib/scrims/format.ts'
  import { MAX_OPEN_REQUESTS } from '#lib/scrims/input.ts'
  import { FALLBACK_MAP_OPTIONS, type MapOption, type ScrimRequest } from '#lib/scrims/rules.ts'
  import type { Board } from './board.svelte'

  let {
    b,
    now,
    mapOptions = FALLBACK_MAP_OPTIONS,
    onPosted,
    onWithdrawMine,
    onEditMine,
  }: {
    b: Board
    now: Date
    mapOptions?: MapOption[]
    onPosted: (n: number) => void
    onWithdrawMine?: (request: ScrimRequest) => void
    onEditMine?: (request: ScrimRequest) => void
  } = $props()

  // The minute `now` falls in, for the calendar layout.
  const nowMinute = $derived(Math.floor(+now / 60_000))
  const clockNow = $derived(new Date(nowMinute * 60_000))
  const today = $derived(centralTodayIso(clockNow))
  const days = $derived(calendarDays(clockNow, 7))

  // How many maps to play (the block's hours) and which maps; no maps means any map.
  let hours = $state(1)
  // Minutes past the hour the next block starts at.
  let startMinute = $state<number>(0)
  // The map chips fold away to leave more room for the calendar.
  let mapsOpen = $state(true)
  let calScroll = $state<HTMLDivElement>()
  // Open on the evening; the calendar scrolls up and down through all 24 hours.
  $effect(() => {
    if (calScroll && calScroll.dataset.placed !== '1') {
      calScroll.dataset.placed = '1'
      const row = calScroll.querySelector<HTMLElement>('.time-label')?.offsetHeight ?? 36
      calScroll.scrollTop = (CALENDAR_FOCUS_HOUR - CALENDAR_START_HOUR) * row
    }
  })
  let picked = $state<string[]>([])
  let placed = $state<PlacedBlock[]>([])
  let hovered = $state<{ dayIso: string; hour: number } | null>(null)

  let showNote = $state(false)
  let note = $state('')
  let crunch = $state(false)
  let crunchNote = $state('')
  let error = $state('')
  let nextBlockId = 0

  // Every map can be asked for; ones outside the season's current pool come last, flagged.
  const poolMaps = $derived(mapOptions.filter((m) => m.inPool).map((m) => m.name))
  const otherMaps = $derived(mapOptions.filter((m) => !m.inPool).map((m) => m.name))
  const offPool = $derived(new Set(otherMaps))
  const OFF_POOL_TITLE = 'Not in the current season map pool'

  const capacity = $derived(Math.max(0, MAX_OPEN_REQUESTS - b.mine.length))
  const slotsSummary = $derived(formatMapsSummary(hours, picked))
  const canPlaceMore = $derived(placed.length < capacity)
  // Time a new block can't cover: drafts placed here, your open requests and your booked scrims.
  // The server refuses the same overlaps; this just stops the block before it's placed.
  const taken = $derived([
    ...placed,
    ...b.mine.map((r) => ({ start: r.window_start, end: r.window_end })),
    ...b.bookings.map((r) => {
      const start = r.booked.offer.proposed_at
      const hours = r.booked.offer.block_count ?? r.map_count
      return { start, end: new Date(+start + hours * 3_600_000) }
    }),
  ])
  const remainingSlots = $derived(Math.max(0, capacity - placed.length))

  const ghost = $derived(
    hovered && canPlaceMore
      ? resolveGhostPlacement({
          dayIso: hovered.dayIso,
          hoveredHour: hovered.hour + startMinute / 60,
          duration: hours,
          now,
          placed: taken,
        })
      : null
  )

  const dayMeta = $derived(
    days.map((iso) => {
      const noon = parseCentralDateTime(`${iso}T12:00`)
      const weekday = noon
        ? noon.toLocaleDateString(undefined, { timeZone: LEAGUE_TIME_ZONE, weekday: 'short' })
        : iso
      const shortDate = noon
        ? noon.toLocaleDateString(undefined, {
            timeZone: LEAGUE_TIME_ZONE,
            month: 'short',
            day: 'numeric',
          })
        : ''
      const fullLabel = noon ? (iso === today ? `Today (${fmtDay(noon)})` : fmtDay(noon)) : iso
      return {
        iso,
        isToday: iso === today,
        weekday,
        shortDate,
        fullLabel,
        nowRow: nowTrackRow(clockNow, iso),
        existingOpen: b.mine
          .map((r) => {
            const clip = clipToDayTrack(r.window_start, r.window_end, iso)
            return clip ? { id: r.id, ...clip, maps: r.maps, mapCount: r.map_count } : null
          })
          .filter((x): x is NonNullable<typeof x> => x !== null),
        existingBooked: b.bookings
          .map((r) => {
            const start = r.booked.offer.proposed_at
            const end = new Date(+start + (r.booked.offer.block_count ?? r.map_count) * 3_600_000)
            const clip = clipToDayTrack(start, end, iso)
            const opp = r.team.id === b.board.me.id ? r.booked.offer.team.name : r.team.name
            return clip ? { id: r.id, ...clip, opp } : null
          })
          .filter((x): x is NonNullable<typeof x> => x !== null),
      }
    })
  )

  // Drop any placed draft whose start has elapsed while the page sat open.
  $effect(() => {
    const t = +clockNow
    if (placed.some((p) => +p.start <= t)) {
      placed = placed.filter((p) => +p.start > t)
    }
  })

  function toggleMap(map: string) {
    error = ''
    picked = picked.includes(map) ? picked.filter((m) => m !== map) : [...picked, map]
  }

  function clearMaps() {
    error = ''
    picked = []
  }

  function setHours(n: number) {
    error = ''
    hours = Math.min(MAX_BLOCK_MAPS, Math.max(1, n))
  }

  /** `hour`: the calendar row; the block starts `startMinute` past it. */
  function placeAt(dayIso: string, hour: number) {
    error = ''
    if (!canPlaceMore) return
    const target = resolveGhostPlacement({
      dayIso,
      hoveredHour: hour + startMinute / 60,
      duration: hours,
      now,
      placed: taken,
    })
    if (!target || target.blocked) return
    placed = [
      ...placed,
      {
        id: `${target.dayIso}-${target.startHour}-${++nextBlockId}`,
        dayIso: target.dayIso,
        startHour: target.startHour,
        start: target.start,
        end: target.end,
        hours,
        maps: [...picked],
      },
    ]
  }

  function removePlaced(id: string) {
    error = ''
    placed = placed.filter((p) => p.id !== id)
  }

  function isCellPast(dayIso: string, hour: number): boolean {
    const dt = slotDate(dayIso, hour + startMinute / 60)
    return !dt || dt <= clockNow
  }

  function cellAriaLabel(dayFull: string, dayIso: string, hour: number): string {
    const timeLabel = formatHourShort(hour + startMinute / 60)
    if (isCellPast(dayIso, hour)) return `${dayFull} ${timeLabel} CT (past)`
    if (!canPlaceMore) return `${dayFull} ${timeLabel} CT — request limit reached`
    const target = resolveGhostPlacement({
      dayIso,
      hoveredHour: hour + startMinute / 60,
      duration: hours,
      now,
      placed: taken,
    })
    if (!target) return `${dayFull} ${timeLabel} CT (unavailable)`
    if (target.blocked)
      return `${dayFull} ${formatHourRange(target.startHour, target.duration)} CT (overlaps a time you’ve posted or booked)`
    return `Place ${hours}-map block (${slotsSummary}) on ${dayFull}, ${formatHourRange(target.startHour, target.duration)} CT`
  }

  function placedShortDay(dayIso: string): string {
    const found = dayMeta.find((d) => d.iso === dayIso)
    if (!found) return dayIso
    return found.isToday ? 'Today' : `${found.weekday} ${found.shortDate}`
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!placed.length || b.board.pending) return
    error = ''
    let posted = 0
    for (const block of [...placed]) {
      const { map_count, maps } = toPostMaps(block.hours, block.maps)
      const ok = await b.post({
        start: block.start,
        end: block.end,
        map_count,
        maps,
        note: note.trim(),
        time_crunch: crunch ? crunchNote.trim() : '',
      })
      if (!ok) {
        error = b.board.error ?? 'Unable to post the request. Try again.'
        break
      }
      placed = placed.filter((x) => x.id !== block.id)
      posted++
    }
    if (posted) {
      note = ''
      showNote = false
      crunch = false
      crunchNote = ''
      onPosted(posted)
    }
  }
</script>

<form class="quick" onsubmit={submit} aria-label="Post your free times">
  <div class="title">
    <div class="title-main">
      <b>Post your free times</b>
      <span>{b.board.me.name}, {b.mine.length} of {MAX_OPEN_REQUESTS} requests open</span>
    </div>
    <span class="tz">Central time (CT) · 1 hr per map</span>
  </div>

  {#if capacity <= 0}
    <div class="full-wrap">
      <p class="full">
        All {MAX_OPEN_REQUESTS} request slots are in use. Withdraw one to post again.
      </p>
      {#if onWithdrawMine && b.mine.length}
        <ul class="full-list">
          {#each b.mine as r (r.id)}
            <li>
              <div>
                <b>{fmtWindow(r.window_start, r.window_end)}</b>
                <span>{formatLabel(r)} · {r.maps.length ? r.maps.join(', ') : 'Any map'}</span>
              </div>
              {#if r.manage !== false}<span class="full-actions">
                  {#if onEditMine}<button
                      type="button"
                      class="btn btn-sm btn-ghost"
                      disabled={!!b.board.pending}
                      onclick={() => onEditMine(r)}>Edit</button
                    >{/if}
                  <button
                    type="button"
                    class="btn btn-sm btn-ghost btn-danger"
                    disabled={!!b.board.pending}
                    onclick={() => onWithdrawMine(r)}>Withdraw</button
                  >
                </span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {:else}
    <div class="picker">
      {#if mapsOpen}
        <div class="map-bar" id="scrim-map-bar" role="group" aria-label="Maps you would play">
          <button
            type="button"
            class="chip chip-any"
            aria-pressed={!picked.length}
            onclick={clearMaps}
            title="Play any map"
          >
            Any map
          </button>

          <span class="sep" aria-hidden="true"></span>

          {#each poolMaps as m (m)}
            {const active = $derived(picked.includes(m))}
            <button type="button" class="chip" aria-pressed={active} onclick={() => toggleMap(m)}
              >{m}</button
            >
          {/each}

          {#if otherMaps.length}
            <span class="sep" aria-hidden="true"></span>
            <span class="off-pool-label">Not in pool</span>
            {#each otherMaps as m (m)}
              {const active = $derived(picked.includes(m))}
              <button
                type="button"
                class="chip chip-off-pool"
                aria-pressed={active}
                title={OFF_POOL_TITLE}
                onclick={() => toggleMap(m)}
                >{m}<span class="visually-hidden">
                  (not in the current season map pool)</span
                ></button
              >
            {/each}
          {/if}
        </div>
      {/if}

      <div class="tray" aria-live="polite">
        <div class="stepper" role="group" aria-label="Number of maps to play">
          <button
            type="button"
            class="step"
            aria-label="One map fewer"
            disabled={hours <= 1}
            onclick={() => setHours(hours - 1)}><Minus size={14} aria-hidden="true" /></button
          >
          <span class="tray-label num">{hours} {hours === 1 ? 'map' : 'maps'} ({hours}h)</span>
          <button
            type="button"
            class="step"
            aria-label="One map more"
            disabled={hours >= MAX_BLOCK_MAPS}
            onclick={() => setHours(hours + 1)}><Plus size={14} aria-hidden="true" /></button
          >
        </div>
        <div class="stepper" role="group" aria-label="Start minutes past the hour">
          <span class="minutes-label">Start at</span>
          {#each START_MINUTES as m (m)}
            <button
              type="button"
              class="step minute num"
              aria-pressed={startMinute === m}
              onclick={() => (startMinute = m)}>:{String(m).padStart(2, '0')}</button
            >
          {/each}
        </div>
        {#if picked.length}
          <div class="tray-pills">
            {#each picked as m (m)}
              <button
                type="button"
                class={['pill', { 'pill-off-pool': offPool.has(m) }]}
                title={offPool.has(m) ? OFF_POOL_TITLE : undefined}
                onclick={() => toggleMap(m)}
                aria-label="Remove {m}"
              >
                {m}
                <X size={12} aria-hidden="true" />
              </button>
            {/each}
          </div>
          <span class="tray-hint">
            {#if picked.length > hours}Pick {hours} of these with your opponent.
            {:else if picked.length < hours}The other {hours - picked.length === 1
                ? 'map is'
                : `${hours - picked.length} maps are`} open.
            {/if}
          </span>
        {:else}
          <span class="tray-hint">
            Any map. {mapsOpen ? 'Pick maps above to narrow it down, then click' : 'Click'} the calendar
            to place your block.
          </span>
        {/if}
        <span class="tray-end">
          {#if picked.length}<button type="button" class="clear" onclick={clearMaps}>Clear</button
            >{/if}
          <button
            type="button"
            class="clear"
            aria-expanded={mapsOpen}
            aria-controls="scrim-map-bar"
            onclick={() => (mapsOpen = !mapsOpen)}>{mapsOpen ? 'Hide maps' : 'Show maps'}</button
          >
        </span>
      </div>
    </div>

    <div
      class="cal-scroll"
      role="region"
      aria-label="7-day calendar, Central time"
      bind:this={calScroll}
      onmouseleave={() => (hovered = null)}
      onfocusout={(e) => {
        const next = e.relatedTarget as Node | null
        if (!next || !e.currentTarget.contains(next)) hovered = null
      }}
    >
      <div class="cal">
        <div class="cal-head">
          <div class="axis-corner" aria-hidden="true">CT</div>
          {#each dayMeta as d (d.iso)}
            <div class={['day-head', { 'is-today': d.isToday }]}>
              <span class="dow">{d.isToday ? 'Today' : d.weekday}</span>
              <span class="dom">{d.shortDate}</span>
            </div>
          {/each}
        </div>

        <div class="cal-body">
          <div class="time-axis" aria-hidden="true">
            {#each CALENDAR_HOURS as h (h)}
              <div class="time-label num">{formatHourShort(h)}</div>
            {/each}
          </div>

          {#each dayMeta as d (d.iso)}
            {const dayPlaced = $derived(placed.filter((p) => p.dayIso === d.iso))}
            {const dayGhost = $derived(ghost && ghost.dayIso === d.iso ? ghost : null)}
            <div class={['day-col', { 'is-today': d.isToday }]}>
              {#each CALENDAR_HOURS as h (h)}
                {const past = $derived(isCellPast(d.iso, h))}
                <button
                  type="button"
                  class={['cell', { past, ready: canPlaceMore && !past }]}
                  disabled={past}
                  aria-label={cellAriaLabel(d.fullLabel, d.iso, h)}
                  onmouseenter={() => !past && (hovered = { dayIso: d.iso, hour: h })}
                  onfocus={() => !past && (hovered = { dayIso: d.iso, hour: h })}
                  onclick={() => placeAt(d.iso, h)}
                ></button>
              {/each}

              {#if d.nowRow !== null}
                <div
                  class="now-line"
                  style:top="calc({d.nowRow} * var(--row-h))"
                  aria-hidden="true"
                ></div>
              {/if}

              {#each d.existingOpen as ex (ex.id)}
                <div
                  class="block-open block"
                  style:top="calc({ex.startRow} * var(--row-h) + 2px)"
                  style:height="calc({ex.spanRows} * var(--row-h) - 4px)"
                  aria-hidden="true"
                >
                  <span class="block-tag">Posted</span>
                  {#if ex.spanRows >= 1.5}
                    <span class="block-maps">
                      {ex.maps.length ? ex.maps.join(' · ') : `${ex.mapCount} any`}
                    </span>
                  {/if}
                </div>
              {/each}

              {#each d.existingBooked as bk (bk.id)}
                <div
                  class="block-booked block"
                  style:top="calc({bk.startRow} * var(--row-h) + 2px)"
                  style:height="calc({bk.spanRows} * var(--row-h) - 4px)"
                  aria-hidden="true"
                >
                  <span class="block-tag">Booked</span>
                  {#if bk.spanRows >= 1.5}
                    <span class="block-maps">vs {bk.opp}</span>
                  {/if}
                </div>
              {/each}

              {#each dayPlaced as p (p.id)}
                <div
                  class={['block-placed block', { 'block-single': p.hours === 1 }]}
                  style:top="calc({p.startHour - CALENDAR_START_HOUR} * var(--row-h) + 2px)"
                  style:height="calc({p.hours} * var(--row-h) - 4px)"
                >
                  <div class="block-top">
                    <span class="block-time num">
                      {formatHourRange(p.startHour, p.hours)}{#if p.hours === 1}
                        <span class="block-inline-map">· {formatMapsSummary(p.hours, p.maps)}</span>
                      {/if}
                    </span>
                    <button
                      type="button"
                      class="block-rm"
                      aria-label="Remove {placedShortDay(p.dayIso)} {formatHourRange(
                        p.startHour,
                        p.hours
                      )} block"
                      onclick={() => removePlaced(p.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                  {#if p.hours >= 2}
                    <span class="block-maps">{formatMapsSummary(p.hours, p.maps)}</span>
                  {/if}
                </div>
              {/each}

              {#if dayGhost}
                <div
                  class={[
                    'block-ghost block',
                    { 'block-single': dayGhost.duration === 1, blocked: dayGhost.blocked },
                  ]}
                  style:top="calc({dayGhost.startHour - CALENDAR_START_HOUR} * var(--row-h) + 2px)"
                  style:height="calc({dayGhost.duration} * var(--row-h) - 4px)"
                  aria-hidden="true"
                >
                  {#if dayGhost.duration === 1}
                    <span class="block-time num">
                      {formatHourRange(dayGhost.startHour, dayGhost.duration)}
                      <span class="block-inline-map">
                        · {dayGhost.blocked ? 'Overlaps' : slotsSummary}
                      </span>
                    </span>
                  {:else}
                    <span class="block-time num">
                      {formatHourRange(dayGhost.startHour, dayGhost.duration)}
                    </span>
                    <span class="block-maps">
                      {dayGhost.blocked ? 'Overlaps your time' : slotsSummary}
                    </span>
                  {/if}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    </div>

    {#if placed.length}
      <div class="placed-strip" aria-label="Placed blocks ready to post">
        {#each placed as p (p.id)}
          <span class="placed-chip">
            <span class="num"
              >{placedShortDay(p.dayIso)} {formatHourRange(p.startHour, p.hours)}</span
            >
            <span class="placed-chip-maps">{formatMapsSummary(p.hours, p.maps)}</span>
            <button
              type="button"
              class="placed-chip-rm"
              aria-label="Remove {placedShortDay(p.dayIso)} {formatHourRange(p.startHour, p.hours)}"
              onclick={() => removePlaced(p.id)}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        {/each}
      </div>
    {/if}

    {#if showNote || crunch}
      <div class="extras">
        {#if showNote}
          <label class="extra-field">
            <span>Note</span>
            <input
              type="text"
              maxlength="280"
              placeholder="Optional — e.g. subs welcome, looking for high-elo practice"
              bind:value={note}
            />
          </label>
        {/if}
        {#if crunch}
          <label class="extra-field">
            <span>Time crunch</span>
            <input
              type="text"
              maxlength="200"
              placeholder="e.g. map 3 must end by 10:00, one player leaves early"
              bind:value={crunchNote}
            />
          </label>
        {/if}
      </div>
    {/if}

    <div class="submit">
      <button type="submit" class="btn btn-primary" disabled={!placed.length || !!b.board.pending}>
        {b.board.pending === 'post'
          ? 'Posting…'
          : placed.length
            ? `Post ${placed.length} ${placed.length === 1 ? 'window' : 'windows'}`
            : 'Post window'}
      </button>
      <span class="hint">
        {#if !placed.length}
          {capacity < MAX_OPEN_REQUESTS ? `Room for ${capacity} more. ` : ''}Place a block on the
          calendar to post.
        {:else if remainingSlots > 0}
          Room for {remainingSlots} more {remainingSlots === 1 ? 'block' : 'blocks'}.
        {:else}
          All {MAX_OPEN_REQUESTS} open slots used.
        {/if}
      </span>

      <div class="extra-toggles">
        <button
          type="button"
          class="toggle-btn"
          aria-pressed={showNote}
          onclick={() => (showNote = !showNote)}
        >
          <MessageSquare size={14} aria-hidden="true" />
          Note{#if note.trim()}<span class="dot" aria-hidden="true"></span>{/if}
        </button>
        <button
          type="button"
          class="toggle-btn"
          aria-pressed={crunch}
          onclick={() => (crunch = !crunch)}
        >
          <Clock size={14} aria-hidden="true" />
          Time crunch{#if crunch && crunchNote.trim()}<span class="dot" aria-hidden="true"
            ></span>{/if}
        </button>
      </div>
    </div>

    {#if error}<p class="err" role="alert">{error}</p>{/if}
  {/if}
</form>

<style>
  .quick {
    --row-h: 36px;
    display: flex;
    flex-direction: column;
    gap: var(--sp-md);
    padding: 16px 18px;
    border: 1px solid var(--scrim-border);
    border-radius: var(--scrim-radius);
    background: var(--scrim-panel);
  }

  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2xs) var(--sp-md);
  }
  .title-main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-3xs) var(--sp-md);
  }
  .title b {
    font-family: var(--font-display);
    font-size: var(--fs-title);
    color: var(--heading);
  }
  .title span,
  .hint,
  .tray-hint {
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .tz {
    font-size: var(--fs-small);
    color: var(--text-muted);
  }

  /* Map picker & active block tray */
  .picker {
    display: flex;
    flex-direction: column;
    gap: var(--sp-sm);
    padding: 10px 12px;
    border: 1px solid rgba(236, 228, 248, 0.1);
    border-radius: var(--r-lg);
    background: var(--scrim-surface);
    transition: border-color 180ms ease;
  }
  .map-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-xs);
  }
  .sep {
    width: 1px;
    height: 22px;
    margin: 0 2px;
    background: rgba(236, 228, 248, 0.14);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2xs);
    min-height: 34px;
    padding: 5px 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--scrim-surface);
    color: var(--text-muted);
    font-family: var(--font-display);
    font-size: var(--fs-body);
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 130ms ease,
      border-color 130ms ease,
      color 130ms ease;
  }
  .chip:hover:not(:disabled) {
    border-color: var(--accent-text);
    color: #fff;
  }
  .chip[aria-pressed='true'] {
    background: var(--pick-bg);
    border-color: var(--pick-border);
    color: #fff;
  }
  .chip-any {
    border-style: dashed;
    border-color: var(--line-strong);
    background: rgba(124, 58, 237, 0.14);
    color: var(--heading);
  }
  .chip-any:hover:not(:disabled) {
    border-color: var(--teal);
    background: rgba(114, 235, 212, 0.091);
    color: #fff;
  }
  .chip-any[aria-pressed='true'] {
    border-color: var(--pick-border);
    background: var(--pick-bg);
    color: #fff;
  }
  .full-actions {
    display: inline-flex;
    gap: var(--sp-2xs);
  }
  /* Starts its own row, so the out-of-pool maps read as a separate group. */
  .off-pool-label {
    flex-basis: 100%;
    margin-top: 0.25rem;
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--text-muted);
  }
  .chip-off-pool {
    border-style: dashed;
    color: var(--text-muted);
  }
  .chip-off-pool[aria-pressed='true'] {
    border-color: var(--gold);
    background: var(--gold-soft);
    color: var(--gold-text);
  }
  .pill-off-pool {
    border-style: dashed;
    border-color: var(--gold);
    background: var(--gold-soft);
    color: var(--gold-text);
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .chip:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .tray {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-xs) var(--sp-sm);
    min-height: 26px;
  }
  .tray-label {
    min-width: 7.5ch;
    font-size: var(--fs-small);
    font-weight: 700;
    color: var(--heading);
    text-align: center;
    white-space: nowrap;
  }
  .stepper {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2xs);
    padding: 2px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--scrim-surface-deep);
  }
  .step {
    display: inline-grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--heading);
    cursor: pointer;
  }
  .step:hover:not(:disabled) {
    background: var(--scrim-surface-raised);
  }
  .minutes-label {
    padding-left: 6px;
    font-size: var(--fs-small);
    color: var(--text-muted);
    white-space: nowrap;
  }
  .step.minute {
    width: 34px;
    color: var(--text-muted);
    font-size: var(--fs-small);
  }
  .step.minute[aria-pressed='true'] {
    background: var(--pick-bg);
    color: #fff;
  }
  .step:focus-visible {
    outline: 2px solid var(--teal);
    outline-offset: 1px;
  }
  .step:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .tray-pills {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2xs);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2xs);
    padding: 2px 8px;
    border: 1px solid rgba(114, 235, 212, 0.273);
    border-radius: var(--r-sm);
    background: rgba(114, 235, 212, 0.078);
    color: var(--teal-text);
    font-family: var(--font-display);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
  }
  .pill:hover {
    border-color: var(--teal);
    background: rgba(114, 235, 212, 0.143);
  }
  .clear {
    padding: 2px 4px;
    border: 0;
    background: none;
    color: var(--text-muted);
    font-size: var(--fs-small);
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .clear:hover {
    color: #fff;
  }

  /* 7-day calendar, 6 AM to 6 AM */
  .tray-end {
    display: inline-flex;
    gap: var(--sp-sm);
    margin-left: auto;
  }
  /* Scrolls both ways: sideways through the week on narrow screens, and up and down through
     the day, about ten hours at a time, with the day headers pinned. */
  .cal-scroll {
    overflow: auto;
    max-height: min(70vh, calc(var(--row-h) * 10 + 34px));
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--scrim-surface-deep);
    scrollbar-color: var(--line-strong) var(--scrim-surface-deep);
  }
  .cal {
    min-width: 640px;
  }
  .cal-head,
  .cal-body {
    display: grid;
    grid-template-columns: 52px repeat(7, minmax(0, 1fr));
  }
  .cal-head {
    position: sticky;
    top: 0;
    z-index: 6;
    border-bottom: 1px solid var(--line);
    background: #1a1030;
  }
  .axis-corner {
    position: sticky;
    left: 0;
    z-index: 7;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #1a1030;
    border-right: 1px solid var(--line);
    font-family: var(--font-display);
    font-size: var(--fs-label);
    font-weight: 700;
    color: var(--text-muted);
  }
  .day-head {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: var(--sp-2xs);
    padding: 7px 4px;
    border-right: 1px solid rgba(236, 228, 248, 0.07);
    font-family: var(--font-display);
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .day-head:last-child {
    border-right: 0;
  }
  .day-head .dow {
    font-weight: 700;
  }
  .day-head .dom {
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .day-head.is-today {
    background: rgba(114, 235, 212, 0.052);
    color: var(--teal);
  }
  .day-head.is-today .dom {
    color: var(--teal-text);
  }

  .time-axis {
    position: sticky;
    left: 0;
    z-index: 3;
    display: flex;
    flex-direction: column;
    background: var(--scrim-surface-deep);
    border-right: 1px solid var(--line);
  }
  .time-label {
    height: var(--row-h);
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    padding: 3px 6px 0 2px;
    border-bottom: 1px solid rgba(236, 228, 248, 0.06);
    font-size: var(--fs-label);
    color: var(--text-muted);
    line-height: 1;
    white-space: nowrap;
  }
  .time-label:last-child {
    border-bottom: 0;
  }

  .day-col {
    position: relative;
    display: flex;
    flex-direction: column;
    border-right: 1px solid rgba(236, 228, 248, 0.07);
  }
  .day-col:last-child {
    border-right: 0;
  }
  .day-col.is-today {
    background: rgba(114, 235, 212, 0.016);
  }

  .cell {
    height: var(--row-h);
    width: 100%;
    padding: 0;
    border: 0;
    border-bottom: 1px solid rgba(236, 228, 248, 0.06);
    background: transparent;
    cursor: pointer;
    transition: background-color 90ms ease;
  }
  .cell:last-of-type {
    border-bottom: 0;
  }
  .cell:hover:not(:disabled) {
    background: rgba(236, 228, 248, 0.045);
  }
  .cell.ready:hover:not(:disabled) {
    background: transparent;
  }
  .cell.past {
    background: repeating-linear-gradient(
      -45deg,
      rgba(236, 228, 248, 0.025) 0 4px,
      transparent 4px 10px
    );
    cursor: not-allowed;
  }
  .cell:focus-visible {
    position: relative;
    z-index: 5;
    outline: 2px solid var(--teal);
    outline-offset: -2px;
  }

  .now-line {
    position: absolute;
    left: 0;
    right: 0;
    height: 2px;
    background: var(--teal);
    pointer-events: none;
    z-index: 2;
  }
  .now-line::before {
    content: '';
    position: absolute;
    left: -3px;
    top: -3px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--teal);
  }

  /* Calendar overlay blocks */
  .block {
    position: absolute;
    left: 3px;
    right: 3px;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    gap: 1px;
    padding: 3px 6px;
    border-radius: var(--r-md);
    overflow: hidden;
    line-height: 1.2;
  }
  .block-open {
    z-index: 1;
    border: 1px solid var(--line-strong);
    background: rgba(124, 58, 237, 0.18);
    color: var(--text-muted);
    pointer-events: none;
  }
  .block-booked {
    z-index: 1;
    border: 1px solid rgba(252, 211, 77, 0.293);
    background: rgba(252, 211, 77, 0.078);
    color: var(--gold-text);
    pointer-events: none;
  }
  .block-tag {
    font-family: var(--font-display);
    font-size: var(--fs-label);
    font-weight: 700;
    opacity: 0.9;
  }

  .block-ghost {
    z-index: 3;
    border: 1.5px dashed var(--teal);
    background: rgba(114, 235, 212, 0.104);
    color: var(--teal-text);
    pointer-events: none;
    transition:
      top 75ms ease-out,
      height 120ms ease-out;
  }
  .block-ghost.blocked {
    border-color: var(--gold);
    background: rgba(252, 211, 77, 0.091);
    color: var(--gold-text);
  }

  .block-placed {
    z-index: 4;
    border: 1.5px solid var(--teal);
    border-left-width: 3px;
    background: rgba(19, 64, 62, 0.94);
    color: var(--teal-text);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
  }
  .block-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2xs);
    min-width: 0;
  }
  .block-time {
    font-size: var(--fs-label);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .block-maps {
    font-size: var(--fs-label);
    color: var(--teal-text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .block-ghost.blocked .block-maps {
    color: var(--gold-text);
  }
  .block-single {
    justify-content: center;
  }
  .block-inline-map {
    font-family: inherit;
    font-weight: 600;
    color: var(--teal-text);
  }
  .block-ghost.blocked .block-inline-map {
    color: var(--gold-text);
  }
  .block-rm {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: rgba(255, 255, 255, 0.12);
    color: var(--teal-text);
    cursor: pointer;
  }
  .block-rm:hover {
    background: rgba(255, 255, 255, 0.26);
    color: #fff;
  }

  /* Placed summary chips */
  .placed-strip {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-xs);
  }
  .placed-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-xs);
    padding: 4px 8px 4px 10px;
    border: 1px solid rgba(114, 235, 212, 0.293);
    border-radius: var(--r-md);
    background: rgba(114, 235, 212, 0.078);
    color: var(--teal-text);
    font-size: var(--fs-small);
  }
  .placed-chip-maps {
    color: var(--teal-text);
  }
  .placed-chip-rm {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--r-sm);
    background: rgba(255, 255, 255, 0.08);
    color: var(--teal-text);
    cursor: pointer;
  }
  .placed-chip-rm:hover {
    background: rgba(255, 255, 255, 0.22);
    color: #fff;
  }

  /* Optional note & time crunch */
  .extras {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--sp-sm);
  }
  .extra-field {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2xs);
    font-size: var(--fs-small);
    font-weight: 600;
    color: var(--text-muted);
  }
  .extra-field input {
    width: 100%;
    min-height: 36px;
  }

  /* Footer submit bar */
  .submit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-sm) var(--sp-md);
  }
  .extra-toggles {
    display: flex;
    align-items: center;
    gap: var(--sp-xs);
    margin-left: auto;
  }
  .toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2xs);
    min-height: 34px;
    padding: 4px 10px;
    border: 1px solid rgba(236, 228, 248, 0.14);
    border-radius: var(--r-md);
    background: transparent;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-weight: 600;
    cursor: pointer;
  }
  .toggle-btn:hover {
    border-color: rgba(236, 228, 248, 0.3);
    color: #fff;
  }
  .toggle-btn[aria-pressed='true'] {
    border-color: rgba(114, 235, 212, 0.358);
    background: rgba(114, 235, 212, 0.078);
    color: var(--teal-text);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--teal);
  }

  .full-wrap {
    display: flex;
    flex-direction: column;
    gap: var(--sp-sm);
  }
  .full-list {
    display: flex;
    flex-direction: column;
    gap: var(--sp-xs);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .full-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-sm) var(--sp-md);
    padding: 10px 12px;
    border: 1px solid rgba(236, 228, 248, 0.1);
    border-radius: var(--r-lg);
    background: var(--scrim-surface);
  }
  .full-list li > div {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3xs);
    font-size: var(--fs-body);
    color: var(--heading);
  }
  .full-list li span {
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .full,
  .err {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--gold-text, var(--gold));
  }

  @media (max-width: 900px) {
    .quick {
      padding: 12px;
    }
    .extra-toggles {
      margin-left: 0;
    }
    .sep {
      display: none;
    }
  }
</style>
