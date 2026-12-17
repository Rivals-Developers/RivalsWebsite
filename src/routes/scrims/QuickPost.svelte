<!--
  Captain's composer: pick maps (or Any map as a wildcard, an hour each) to size a scrim block,
  hover the 7-day evening calendar to preview a ghost block, click to place it, then post.
  Capacity is the 3-open cap, so the calendar stops you before the server would.
-->
<script lang="ts">
  import { Clock, MessageSquare, Plus, X } from 'lucide-svelte'
  import { parseCentralDateTime } from '$lib/central-time'
  import { LEAGUE_TIME_ZONE } from '$lib/meta'
  import {
    ANY_MAP,
    CALENDAR_HOURS,
    CALENDAR_START_HOUR,
    MAX_BLOCK_MAPS,
    calendarDays,
    centralTodayIso,
    clipToDayTrack,
    formatHourRange,
    formatHourShort,
    formatSlotsSummary,
    nowTrackRow,
    resolveGhostPlacement,
    slotDate,
    toPostMaps,
    type PlacedBlock,
  } from '$lib/scrims/composer'
  import { fmtDay, fmtWindow, formatLabel } from '$lib/scrims/format'
  import { MAX_OPEN_REQUESTS } from '$lib/scrims/input'
  import { MAP_POOL, type ScrimRequest } from '$lib/scrims/rules'
  import type { Board } from './board.svelte'

  let {
    b,
    now,
    onPosted,
    onWithdrawMine,
  }: {
    b: Board
    now: Date
    onPosted: (n: number) => void
    onWithdrawMine?: (request: ScrimRequest) => void
  } = $props()

  // Bucket `now` to the minute for calendar layout derivations so the 1s board clock doesn't churn.
  const nowMinute = $derived(Math.floor(+now / 60_000))
  const clockNow = $derived(new Date(nowMinute * 60_000))
  const today = $derived(centralTodayIso(clockNow))
  const days = $derived(calendarDays(clockNow, 7))

  let slots = $state<string[]>([])
  let placed = $state<PlacedBlock[]>([])
  let hovered = $state<{ dayIso: string; hour: number } | null>(null)
  let nudgeMaps = $state(false)
  let nudgeTimer: ReturnType<typeof setTimeout> | null = null
  let anyBtn = $state<HTMLButtonElement>()

  let showNote = $state(false)
  let note = $state('')
  let crunch = $state(false)
  let crunchNote = $state('')
  let error = $state('')
  let nextBlockId = 0

  const capacity = $derived(Math.max(0, MAX_OPEN_REQUESTS - b.mine.length))
  const anyCount = $derived(slots.filter((s) => s === ANY_MAP).length)
  const slotsSummary = $derived(formatSlotsSummary(slots))
  const canPlaceMore = $derived(placed.length < capacity)
  const remainingSlots = $derived(Math.max(0, capacity - placed.length))

  const ghost = $derived(
    hovered && slots.length > 0 && canPlaceMore
      ? resolveGhostPlacement({
          dayIso: hovered.dayIso,
          hoveredHour: hovered.hour,
          duration: slots.length,
          now,
          placed,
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

  function addWildcard() {
    error = ''
    if (slots.length >= MAX_BLOCK_MAPS) return
    slots = [...slots, ANY_MAP]
  }

  function toggleMap(map: string) {
    error = ''
    if (slots.includes(map)) {
      slots = slots.filter((s) => s !== map)
    } else if (slots.length < MAX_BLOCK_MAPS) {
      slots = [...slots, map]
    }
  }

  function removeSlotAt(index: number) {
    slots = slots.filter((_, i) => i !== index)
  }

  function clearSlots() {
    slots = []
  }

  function triggerMapNudge() {
    nudgeMaps = true
    if (nudgeTimer) clearTimeout(nudgeTimer)
    nudgeTimer = setTimeout(() => (nudgeMaps = false), 700)
    anyBtn?.focus()
  }

  function placeAt(dayIso: string, hour: number) {
    error = ''
    if (!slots.length) {
      triggerMapNudge()
      return
    }
    if (!canPlaceMore) return
    const target = resolveGhostPlacement({
      dayIso,
      hoveredHour: hour,
      duration: slots.length,
      now,
      placed,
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
        slots: [...slots],
      },
    ]
  }

  function removePlaced(id: string) {
    error = ''
    placed = placed.filter((p) => p.id !== id)
  }

  function isCellPast(dayIso: string, hour: number): boolean {
    const dt = slotDate(dayIso, hour)
    return !dt || dt <= clockNow
  }

  function cellAriaLabel(dayFull: string, dayIso: string, hour: number): string {
    const timeLabel = formatHourShort(hour)
    if (isCellPast(dayIso, hour)) return `${dayFull} ${timeLabel} CT (past)`
    if (!slots.length) return `${dayFull} ${timeLabel} CT — pick maps above first`
    if (!canPlaceMore) return `${dayFull} ${timeLabel} CT — request limit reached`
    const target = resolveGhostPlacement({
      dayIso,
      hoveredHour: hour,
      duration: slots.length,
      now,
      placed,
    })
    if (!target) return `${dayFull} ${timeLabel} CT (unavailable)`
    if (target.blocked)
      return `${dayFull} ${formatHourRange(target.startHour, target.duration)} CT (overlaps placed block)`
    return `Place ${slots.length}-map block (${slotsSummary}) on ${dayFull}, ${formatHourRange(target.startHour, target.duration)} CT`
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
      const { map_count, maps } = toPostMaps(block.slots)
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
              <button
                type="button"
                class="btn btn-sm btn-ghost btn-danger"
                disabled={!!b.board.pending}
                onclick={() => onWithdrawMine(r)}>Withdraw</button
              >
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {:else}
    <div class="picker" class:nudge={nudgeMaps}>
      <div class="map-bar" role="group" aria-label="Build your scrim block by picking maps">
        <button
          bind:this={anyBtn}
          type="button"
          class="chip chip-any"
          class:has-any={anyCount > 0}
          disabled={slots.length >= MAX_BLOCK_MAPS}
          onclick={addWildcard}
          title="Add a wildcard hour for any map"
        >
          <Plus size={14} aria-hidden="true" />
          Any map
          {#if anyCount > 0}<span class="badge-n">×{anyCount}</span>{/if}
        </button>

        <span class="sep" aria-hidden="true"></span>

        {#each MAP_POOL as m (m)}
          {@const active = slots.includes(m)}
          <button
            type="button"
            class="chip"
            aria-pressed={active}
            disabled={!active && slots.length >= MAX_BLOCK_MAPS}
            onclick={() => toggleMap(m)}>{m}</button
          >
        {/each}
      </div>

      <div class="tray" aria-live="polite">
        {#if slots.length}
          <span class="tray-label num">
            {slots.length}
            {slots.length === 1 ? 'map' : 'maps'} ({slots.length}h)
          </span>
          <div class="tray-pills">
            {#each slots as s, i (`${s}-${i}`)}
              <button
                type="button"
                class="pill"
                class:pill-any={s === ANY_MAP}
                onclick={() => removeSlotAt(i)}
                aria-label="Remove {s === ANY_MAP ? 'Any map' : s} from block"
              >
                {s === ANY_MAP ? 'Any map' : s}
                <X size={12} aria-hidden="true" />
              </button>
            {/each}
          </div>
          <button type="button" class="clear" onclick={clearSlots}>Clear</button>
        {:else}
          <span class="tray-hint">
            Pick 1–{MAX_BLOCK_MAPS} maps (or Any map) to size your block, then click the calendar to place
            it.
          </span>
        {/if}
      </div>
    </div>

    <div
      class="cal-scroll"
      role="region"
      aria-label="7-day evening calendar, Central time"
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
            <div class="day-head" class:is-today={d.isToday}>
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
            {@const dayPlaced = placed.filter((p) => p.dayIso === d.iso)}
            {@const dayGhost = ghost && ghost.dayIso === d.iso ? ghost : null}
            <div class="day-col" class:is-today={d.isToday}>
              {#each CALENDAR_HOURS as h (h)}
                {@const past = isCellPast(d.iso, h)}
                <button
                  type="button"
                  class="cell"
                  class:past
                  class:ready={slots.length > 0 && canPlaceMore && !past}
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
                  class="block-placed block"
                  class:block-single={p.slots.length === 1}
                  style:top="calc({p.startHour - CALENDAR_START_HOUR} * var(--row-h) + 2px)"
                  style:height="calc({p.slots.length} * var(--row-h) - 4px)"
                >
                  <div class="block-top">
                    <span class="block-time num">
                      {formatHourRange(p.startHour, p.slots.length)}{#if p.slots.length === 1}
                        <span class="block-inline-map">· {formatSlotsSummary(p.slots)}</span>
                      {/if}
                    </span>
                    <button
                      type="button"
                      class="block-rm"
                      aria-label="Remove {placedShortDay(p.dayIso)} {formatHourRange(
                        p.startHour,
                        p.slots.length
                      )} block"
                      onclick={() => removePlaced(p.id)}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                  {#if p.slots.length >= 2}
                    <span class="block-maps">{formatSlotsSummary(p.slots)}</span>
                  {/if}
                </div>
              {/each}

              {#if dayGhost}
                <div
                  class="block-ghost block"
                  class:block-single={dayGhost.duration === 1}
                  class:blocked={dayGhost.blocked}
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
                      {dayGhost.blocked ? 'Overlaps placed block' : slotsSummary}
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
              >{placedShortDay(p.dayIso)} {formatHourRange(p.startHour, p.slots.length)}</span
            >
            <span class="placed-chip-maps">{formatSlotsSummary(p.slots)}</span>
            <button
              type="button"
              class="placed-chip-rm"
              aria-label="Remove {placedShortDay(p.dayIso)} {formatHourRange(
                p.startHour,
                p.slots.length
              )}"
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
    gap: 12px;
    padding: 16px 18px;
    border: 1px solid var(--scrim-border);
    border-radius: 10px;
    background: var(--scrim-panel);
  }

  .title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px 12px;
  }
  .title-main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 12px;
  }
  .title b {
    font-family: var(--font-display);
    font-size: 17px;
    color: #f6f1ff;
  }
  .title span,
  .hint,
  .tray-hint {
    font-size: 13px;
    color: #b1a5cc;
  }
  .tz {
    font-size: 13px;
    color: #b1a5cc;
  }

  /* Map picker & active block tray */
  .picker {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid rgba(236, 228, 248, 0.1);
    border-radius: 8px;
    background: #1b182c;
    transition: border-color 180ms ease;
  }
  .picker.nudge {
    border-color: #72ebd4;
  }
  .map-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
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
    gap: 5px;
    min-height: 34px;
    padding: 5px 11px;
    border: 1px solid #54486b;
    border-radius: 6px;
    background: #242037;
    color: #d9cfea;
    font-family: var(--font-display);
    font-size: 13.5px;
    font-weight: 700;
    cursor: pointer;
    transition:
      background-color 130ms ease,
      border-color 130ms ease,
      color 130ms ease;
  }
  .chip:hover:not(:disabled) {
    border-color: #8d7bb8;
    color: #fff;
  }
  .chip[aria-pressed='true'] {
    background: #72ebd4;
    border-color: #72ebd4;
    color: #0f2522;
  }
  .chip-any {
    border-style: dashed;
    border-color: #7a68a6;
    background: rgba(124, 58, 237, 0.14);
    color: #ede7ff;
  }
  .chip-any:hover:not(:disabled) {
    border-color: #72ebd4;
    background: rgba(114, 235, 212, 0.14);
    color: #fff;
  }
  .chip-any.has-any {
    border-color: #72ebd4;
    background: rgba(114, 235, 212, 0.16);
    color: #b7fff3;
  }
  .badge-n {
    padding: 0 5px;
    border-radius: 999px;
    background: #72ebd4;
    color: #0f2522;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .chip:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .tray {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    min-height: 26px;
  }
  .tray-label {
    font-size: 13px;
    color: #72ebd4;
    white-space: nowrap;
  }
  .tray-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border: 1px solid rgba(114, 235, 212, 0.42);
    border-radius: 999px;
    background: rgba(114, 235, 212, 0.12);
    color: #e6fffa;
    font-family: var(--font-display);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .pill:hover {
    border-color: #72ebd4;
    background: rgba(114, 235, 212, 0.22);
  }
  .pill-any {
    border-style: dashed;
  }
  .clear {
    margin-left: auto;
    padding: 2px 4px;
    border: 0;
    background: none;
    color: #b1a5cc;
    font-size: 13px;
    text-decoration: underline;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .clear:hover {
    color: #fff;
  }

  /* 7-day evening calendar */
  .cal-scroll {
    overflow-x: auto;
    border: 1px solid #403657;
    border-radius: 8px;
    background: #171525;
    scrollbar-color: #6b5a97 #171525;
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
    border-bottom: 1px solid #3c3252;
    background: #1e1a30;
  }
  .axis-corner {
    position: sticky;
    left: 0;
    z-index: 4;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #1e1a30;
    border-right: 1px solid #3c3252;
    font-family: var(--font-display);
    font-size: 12px;
    font-weight: 700;
    color: #9e91bc;
  }
  .day-head {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 5px;
    padding: 7px 4px;
    border-right: 1px solid rgba(236, 228, 248, 0.07);
    font-family: var(--font-display);
    font-size: 13px;
    color: #d9cfea;
  }
  .day-head:last-child {
    border-right: 0;
  }
  .day-head .dow {
    font-weight: 700;
  }
  .day-head .dom {
    font-size: 12.5px;
    color: #9e91bc;
  }
  .day-head.is-today {
    background: rgba(114, 235, 212, 0.08);
    color: #72ebd4;
  }
  .day-head.is-today .dom {
    color: #b7fff3;
  }

  .time-axis {
    position: sticky;
    left: 0;
    z-index: 3;
    display: flex;
    flex-direction: column;
    background: #1a1729;
    border-right: 1px solid #3c3252;
  }
  .time-label {
    height: var(--row-h);
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    padding: 3px 6px 0 2px;
    border-bottom: 1px solid rgba(236, 228, 248, 0.06);
    font-size: 12px;
    color: #9e91bc;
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
    background: rgba(114, 235, 212, 0.025);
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
    outline: 2px solid #72ebd4;
    outline-offset: -2px;
  }

  .now-line {
    position: absolute;
    left: 0;
    right: 0;
    height: 2px;
    background: #72ebd4;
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
    background: #72ebd4;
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
    border-radius: 6px;
    overflow: hidden;
    line-height: 1.2;
  }
  .block-open {
    z-index: 1;
    border: 1px solid #6b5a97;
    background: rgba(124, 58, 237, 0.18);
    color: #d9cfea;
    pointer-events: none;
  }
  .block-booked {
    z-index: 1;
    border: 1px solid rgba(252, 211, 77, 0.45);
    background: rgba(252, 211, 77, 0.12);
    color: #fde68a;
    pointer-events: none;
  }
  .block-tag {
    font-family: var(--font-display);
    font-size: 11.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.9;
  }

  .block-ghost {
    z-index: 3;
    border: 1.5px dashed #72ebd4;
    background: rgba(114, 235, 212, 0.16);
    color: #d6fff7;
    pointer-events: none;
    transition:
      top 75ms ease-out,
      height 120ms ease-out;
  }
  .block-ghost.blocked {
    border-color: #fcd34d;
    background: rgba(252, 211, 77, 0.14);
    color: #fde68a;
  }

  .block-placed {
    z-index: 4;
    border: 1.5px solid #72ebd4;
    border-left-width: 3px;
    background: rgba(19, 64, 62, 0.94);
    color: #f0fffc;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
  }
  .block-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }
  .block-time {
    font-size: 12px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .block-maps {
    font-size: 12px;
    color: #b7fff3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .block-ghost.blocked .block-maps {
    color: #fde68a;
  }
  .block-single {
    justify-content: center;
  }
  .block-inline-map {
    font-family: var(--font-body);
    font-weight: 500;
    color: #b7fff3;
  }
  .block-ghost.blocked .block-inline-map {
    color: #fde68a;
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
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.12);
    color: #ecfffb;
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
    gap: 6px;
  }
  .placed-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 8px 4px 10px;
    border: 1px solid rgba(114, 235, 212, 0.45);
    border-radius: 6px;
    background: rgba(114, 235, 212, 0.12);
    color: #f0fffc;
    font-size: 13px;
  }
  .placed-chip-maps {
    color: #b7fff3;
  }
  .placed-chip-rm {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.08);
    color: #e6fffa;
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
    gap: 10px;
  }
  .extra-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 13px;
    font-weight: 600;
    color: #d9cfea;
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
    gap: 8px 12px;
  }
  .extra-toggles {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  .toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 34px;
    padding: 4px 10px;
    border: 1px solid rgba(236, 228, 248, 0.14);
    border-radius: 6px;
    background: transparent;
    color: #c5bbda;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .toggle-btn:hover {
    border-color: rgba(236, 228, 248, 0.3);
    color: #fff;
  }
  .toggle-btn[aria-pressed='true'] {
    border-color: rgba(114, 235, 212, 0.55);
    background: rgba(114, 235, 212, 0.12);
    color: #b7fff3;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #72ebd4;
  }

  .full-wrap {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .full-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .full-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 10px 12px;
    border: 1px solid rgba(236, 228, 248, 0.1);
    border-radius: 8px;
    background: #1b182c;
  }
  .full-list li > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: 13.5px;
    color: #f6f1ff;
  }
  .full-list li span {
    font-size: 13px;
    color: #b1a5cc;
  }
  .full,
  .err {
    margin: 0;
    font-size: 14px;
    color: var(--gold-text, #fcd34d);
  }

  @media (max-width: 720px) {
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
