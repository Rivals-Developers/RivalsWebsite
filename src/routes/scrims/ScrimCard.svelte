<!--
  One open request: who, when, and exact start-time chips. Offers are composed inline.
-->
<script lang="ts">
  import { resolve } from '$app/paths'
  import { tick } from 'svelte'
  import TeamBadge from './TeamBadge.svelte'
  import TeamName from './TeamName.svelte'
  import type { Board } from './board.svelte'
  import { availableBlocks, type Offer, type ScrimRequest } from '#lib/scrims/rules.ts'
  import {
    offerRange,
    endsSoon,
    fmtLocalWindow,
    fmtStanding,
    fmtHour,
    fmtTime,
    fmtDay,
    artFor,
    type Art,
  } from '#lib/scrims/format.ts'

  let {
    r,
    art = {},
    now,
    starts,
    fitsFrom = null,
    board = null,
    signedIn,
    own = false,
    teammate = false,
    offered = null,
    target = false,
    onOffer,
    onWithdrawOffer,
    onWithdrawMine,
    onReviewOffers,
  }: {
    r: ScrimRequest
    art?: Art
    now: Date
    starts: Date[]
    /** First start inside one of my own open windows, preselected so the offer lines up. */
    fitsFrom?: Date | null
    board?: Board | null
    signedIn: boolean
    own?: boolean
    /** Posted by my own league team (or a teammate): no offers, since teammates can't scrim. */
    teammate?: boolean
    offered?: Offer | null
    target?: boolean
    onOffer?: (request: ScrimRequest, when: Date, blocks: number) => void | Promise<void>
    onWithdrawOffer?: (request: ScrimRequest, offer: Offer) => void
    onWithdrawMine?: (request: ScrimRequest) => void
    /** Opens wherever incoming offers are answered; without it the link jumps to #scrim-inbox. */
    onReviewOffers?: () => void
  } = $props()

  let pickedMs = $state<number | null>(null)
  let composing = $state(false)
  let note = $state('')
  let error = $state('')
  let noteInput = $state<HTMLInputElement>()

  const slot = $derived(starts.find((d) => +d === pickedMs) ?? fitsFrom ?? starts[0] ?? null)
  // Starts are 15 minutes apart, so a long window has dozens: pick the hour, then the minutes.
  const hourOf = (d: Date) => Math.floor(+d / 3_600_000)
  const startHours = $derived(starts.filter((d, i) => !i || hourOf(d) !== hourOf(starts[i - 1])))
  const hourStarts = $derived(slot ? starts.filter((d) => hourOf(d) === hourOf(slot)) : [])
  let selectedBlocks = $state<number>()
  const maxBlocks = $derived(slot ? availableBlocks(r, slot) : 0)
  const blocks = $derived(Math.min(selectedBlocks ?? maxBlocks, maxBlocks))
  const live = $derived(r.window_start <= now)
  const ending = $derived(endsSoon(r, now))
  const today = $derived(fmtDay(r.window_start) === fmtDay(now))
  // "Starts in 2 h 40 min", only for today's windows that haven't opened yet.
  const startsIn = $derived.by(() => {
    if (!today || live) return ''
    const mins = Math.max(1, Math.round((+r.window_start - +now) / 60_000))
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return `Starts in ${h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`}`
  })
  const local = $derived(fmtLocalWindow(r.window_start, r.window_end))
  const standing = $derived(fmtStanding(r.team))
  const wildcards = $derived(Math.max(0, r.map_count - r.maps.length))
  const pendingOffers = $derived(r.offers.filter((o) => o.status === 'pending').length)
  const clash = $derived(
    board && slot
      ? board.bookings.find((k) => Math.abs(+k.booked.offer.proposed_at - +slot) < 2 * 3600_000)
      : null
  )

  function pick(d: Date) {
    selectedBlocks = undefined
    pickedMs = +d
    if (composing) saveDraft()
  }
  /** Move to another hour, keeping the minutes when that hour still has them. */
  function pickHour(first: Date) {
    const inHour = starts.filter((d) => hourOf(d) === hourOf(first))
    pick(inHour.find((d) => d.getUTCMinutes() === slot?.getUTCMinutes()) ?? first)
  }
  function saveDraft() {
    if (!board || !slot) return
    board.offerDrafts.set(r.id, { time: +slot, note })
    board.persistOfferDrafts()
  }
  async function openComposer() {
    note = board?.offerDrafts.get(r.id)?.note ?? ''
    error = ''
    composing = true
    await tick()
    noteInput?.focus()
  }
  function closeComposer() {
    composing = false
    error = ''
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (!board || !slot || board.board.pending) return
    error = ''
    const when = slot
    const count = blocks
    const result = await board.sendOffer(r.id, when, note, count)
    if (result === 'sent') {
      board.offerDrafts.delete(r.id)
      board.persistOfferDrafts()
      composing = false
      note = ''
      await onOffer?.(r, when, count)
    } else if (result === 'same-team') {
      composing = false
      error = 'You’re on the same team, so you can’t scrim each other.'
    } else if (result === 'closed') {
      composing = false
      error = 'This request has closed. Pick another team.'
    } else if (result === 'elapsed' || result === 'unavailable') {
      error =
        result === 'elapsed'
          ? 'That time has passed. Pick a later start.'
          : 'That time is no longer available. Pick another start.'
    } else error = board.board.error ?? 'Unable to send the offer. Try again.'
  }

  const signInHref = $derived(
    `${resolve('/auth/login')}?returnTo=${encodeURIComponent(`/scrims?request=${r.id}`)}`
  )
</script>

<article class={['card', { today, live, own, target }]} data-request-id={r.id}>
  <div class="when-col">
    <span class="t-start num">{fmtTime(r.window_start)}</span>
    <span class="t-end">to <b class="num">{fmtTime(r.window_end)}</b> CT</span>
    {#if startsIn}<span class="t-soon">{startsIn}</span>{/if}
    {#if local}<span class="t-local">{local}</span>{/if}
  </div>
  <div class="head">
    <TeamBadge team={r.team} size={36} />
    <div class="who">
      <h3>
        <TeamName team={r.team} />{#if own}&nbsp;<span class="you">(you)</span>{/if}
      </h3>
      {#if standing}<p class="standing">{standing}</p>{/if}
    </div>
    {#if own}
      <span class="badge own">Your request</span>
    {:else if teammate}
      <span class="badge own">Your team</span>
    {:else if live}
      <span class="badge live"><span class="live-dot"></span>{ending || 'Live now'}</span>
    {/if}
  </div>

  {#if r.maps.length > r.map_count}
    <p class="map-choice">
      {r.map_count === 1 ? 'One map' : `${r.map_count} maps`}, chosen from {r.maps.length}:
    </p>
  {/if}
  <div class="maps">
    {#if r.maps.length}
      {#each r.maps as m (m)}
        {const src = $derived(artFor(art, m))}
        <figure class={{ illustrated: !!src }}>
          <figcaption>{m}</figcaption>
          {#if src}<img {src} alt="" loading="lazy" />{/if}
        </figure>
      {/each}
      {#if wildcards > 0}
        <figure class="wildcard">
          <figcaption>{wildcards === 1 ? 'Any map' : `+${wildcards} any`}</figcaption>
          <div class="any-tile" aria-hidden="true">?</div>
        </figure>
      {/if}
    {:else}
      <span class="any">{r.map_count === 1 ? 'Any map' : `${r.map_count} maps · Any`}</span>
    {/if}
  </div>
  {#if r.note}<p class="note">“{r.note}”</p>{/if}
  {#if r.time_crunch}<p class="crunch" role="note"><b>Time crunch:</b> {r.time_crunch}</p>{/if}

  {#if !own && !teammate && !offered && slot && (board || !signedIn)}
    <div class="picker">
      {#if starts.length > 1 || maxBlocks > 1}
        <strong>Choose your time (CT)</strong>
        <div class="choices" role="group" aria-label="Start hour for {r.team.name}">
          <span>Start hour</span>
          <div class="chips">
            {#each startHours as d (hourOf(d))}
              <button
                type="button"
                class="chip"
                aria-pressed={hourOf(d) === hourOf(slot)}
                onclick={() => pickHour(d)}>{fmtHour(d)}</button
              >
            {/each}
          </div>
        </div>
        <div class="choices" role="group" aria-label="Start time for {r.team.name}">
          <span>Start time</span>
          <div class="chips">
            {#each hourStarts as d (+d)}
              <button type="button" class="chip" aria-pressed={+d === +slot} onclick={() => pick(d)}
                >{fmtTime(d)}</button
              >
            {/each}
          </div>
        </div>
        <div class="choices" role="group" aria-label="Duration for {r.team.name}">
          <span>Duration</span>
          <div class="chips">
            {#if maxBlocks === 1}
              <span>1 hour · ends at {fmtTime(new Date(+slot + 3600000))}</span>
            {:else}
              {#each Array.from({ length: maxBlocks }, (_, i) => i + 1) as count (count)}
                <button
                  type="button"
                  class="chip"
                  aria-pressed={blocks === count}
                  onclick={() => (selectedBlocks = count)}
                  >{count} {count === 1 ? 'hour' : 'hours'}</button
                >
              {/each}
            {/if}
          </div>
        </div>
      {:else}
        <strong>Only available time · {offerRange(slot, blocks)} CT</strong>
      {/if}
    </div>
  {/if}

  <div class="foot">
    {#if own}
      <span class="hint"
        >{pendingOffers
          ? `${pendingOffers} pending ${pendingOffers === 1 ? 'offer' : 'offers'}`
          : 'Waiting for offers'}</span
      >
      <div class="actions">
        {#if pendingOffers}<a
            class="btn btn-sm btn-primary"
            href="#scrim-inbox"
            onclick={(e) => {
              if (!onReviewOffers) return
              e.preventDefault()
              onReviewOffers()
            }}>Review offers</a
          >{/if}
        <button
          type="button"
          class="btn btn-sm btn-ghost btn-danger"
          onclick={() => onWithdrawMine?.(r)}>Withdraw<span class="sr-only"> request</span></button
        >
      </div>
    {:else if teammate && !offered}
      <span class="hint"
        >{pendingOffers
          ? `${pendingOffers} pending ${pendingOffers === 1 ? 'offer' : 'offers'}. `
          : ''}A captain or whoever posted this can change it.</span
      >
    {:else if board && offered && offered.proposed_at <= now}
      <!-- The poster can no longer book it, and it holds this side's one pending offer here. -->
      <span class="hint">Your offered start, {fmtTime(offered.proposed_at)} CT, has passed</span>
      {#if offered.manage !== false}
        <button
          type="button"
          class="btn btn-sm btn-primary"
          disabled={!!board.board.pending}
          onclick={() => onWithdrawOffer?.(r, offered)}
          >Withdraw and pick a new time<span class="sr-only"> for {r.team.name}</span></button
        >
      {/if}
    {:else if board && offered}
      <span class="hint ok"
        >{`${offered.manage === false ? 'Your team offered' : 'Offered'} ${offerRange(offered.proposed_at, offered.block_count)} CT, waiting`}</span
      >
      {#if offered.manage !== false}
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          disabled={!!board.board.pending}
          onclick={() => onWithdrawOffer?.(r, offered)}
          >Withdraw offer<span class="sr-only"> to {r.team.name}</span></button
        >
      {/if}
    {:else if board && slot}
      {#if !composing}
        <button type="button" class="btn btn-sm btn-primary" onclick={openComposer}
          >Review offer · {offerRange(slot, blocks)}</button
        >
      {/if}
    {:else if !signedIn}
      <a
        class="btn btn-sm btn-primary"
        href={signInHref}
        aria-label="Sign in to offer {slot ? fmtTime(slot) : ''} CT to {r.team.name}"
        >Sign in to offer</a
      >
    {:else}
      <span class="hint">Your account can’t take part in scrims.</span>
    {/if}
  </div>

  {#if composing && board && slot}
    <form class="offer" onsubmit={submit}>
      <div class="when">
        <span>Offering {offerRange(slot, blocks)} CT</span>
      </div>
      <input
        bind:this={noteInput}
        type="text"
        maxlength="280"
        placeholder="Optional note (subs welcome, map pref)"
        aria-label="Optional note to {r.team.name}"
        bind:value={note}
        oninput={saveDraft}
        onkeydown={(e) => e.key === 'Escape' && (e.preventDefault(), closeComposer())}
      />
      <button type="submit" class="btn btn-sm btn-primary" disabled={!!board.board.pending}
        >{board.board.pending === 'offer' ? 'Sending…' : 'Send offer'}</button
      >
      <button type="button" class="btn btn-sm btn-ghost" onclick={closeComposer}>Back</button>
      {#if clash}
        <p class="warn" role="status">
          Within 2h of your booked scrim at {fmtTime(clash.booked.offer.proposed_at)} CT.
        </p>
      {/if}
    </form>
  {/if}
  {#if error}<p class="warn" role="alert">{error}</p>{/if}
</article>

<style>
  /* Schedule-board card: the window is the headline, so it gets its own column. */
  .card {
    --edge: var(--scrim-border);
    --when-bg: var(--scrim-surface-deep);
    display: grid;
    /* The team name keeps room; a long row of actions wraps instead of squeezing it. */
    grid-template-columns: 150px minmax(10rem, 1fr) minmax(0, max-content);
    container: scrim-card / inline-size;
    column-gap: var(--sp-lg);
    padding: 16px 18px 16px 0;
    border: 1px solid var(--edge);
    border-radius: var(--scrim-radius);
    background: linear-gradient(
      90deg,
      var(--when-bg) 0 149px,
      var(--scrim-border) 149px 150px,
      var(--scrim-panel) 150px
    );
    scroll-margin-top: 5rem;
    transition: border-color 160ms ease;
  }
  .card > :not(.when-col, .foot) {
    grid-column: 2 / -1;
  }
  /* The action sits beside the team name, so a card is no taller than its content. */
  .card > .head {
    grid-column: 2;
  }
  /* One card among many: its action is a tint, so a full board isn't a wall of solid buttons. */
  .foot .btn-primary {
    border: 1px solid var(--pick-border);
    background: var(--brand-soft);
    color: var(--heading);
  }
  .foot .btn-primary:focus-visible {
    outline-color: var(--you);
    outline-offset: 2px;
  }
  @media (hover: hover) {
    .foot .btn-primary:hover {
      background: var(--pick-bg);
      color: #fff;
    }
  }
  .card > .foot {
    grid-column: 3;
    grid-row: 1;
    align-self: center;
    justify-content: flex-end;
    margin-top: 0;
  }
  /* A narrow card (the board between its filters and desk) puts its actions under the name. */
  @container scrim-card (max-width: 36rem) {
    .card > .head {
      grid-column: 2 / -1;
    }
    .card > .foot {
      grid-column: 2 / -1;
      grid-row: auto;
      justify-content: flex-start;
      margin-top: 12px;
    }
  }
  @media (hover: hover) {
    .card:hover {
      --edge: var(--surface-border-hover);
    }
  }
  /* Today: teal border and a teal-tinted time column. */
  .card.today {
    --edge: rgba(94, 234, 212, 0.32);
    --when-bg: rgba(94, 234, 212, 0.08);
  }
  @media (hover: hover) {
    .card.today:hover {
      --edge: rgba(94, 234, 212, 0.55);
    }
  }
  .today .t-start {
    color: var(--teal-text);
  }
  .t-soon {
    margin-top: 4px;
    font-size: var(--fs-small);
    font-weight: 600;
    color: var(--teal-text);
  }
  /* Open right now: the same green as a live match card. */
  .card.live {
    --edge: rgba(74, 222, 128, 0.35);
  }
  @media (hover: hover) {
    .card.live:hover {
      --edge: rgba(74, 222, 128, 0.55);
    }
  }
  .when-col {
    grid-column: 1;
    grid-row: 1 / span 20;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3xs);
    padding-left: 18px;
    font-variant-numeric: tabular-nums;
  }
  .t-start {
    font-family: var(--font-display);
    font-size: var(--fs-heading);
    line-height: 1.05;
    color: var(--heading);
    white-space: nowrap;
  }
  .live .t-start {
    color: var(--good-text);
  }
  .t-end {
    font-size: var(--fs-small);
    color: var(--scrim-muted);
  }
  .t-end b {
    font-family: var(--font-display);
    font-weight: 700;
    color: var(--text-muted);
  }
  .t-local {
    margin-top: 4px;
    font-size: var(--fs-small);
    color: var(--scrim-muted);
  }
  .card.own {
    background: linear-gradient(90deg, var(--scrim-surface-deep) 0 150px, var(--scrim-panel) 150px);
    --edge: rgba(192, 132, 252, 0.6);
  }
  .card.target {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-xs) var(--sp-sm);
  }
  /* Room for the name before the badge; when tight, the badge drops below it. */
  .who {
    min-width: 0;
    flex: 1 1 7rem;
  }
  h3 {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--fs-title);
    font-weight: 700;
    line-height: 1.2;
    color: var(--heading);
    overflow-wrap: anywhere;
  }
  .you,
  .standing,
  .hint {
    color: var(--scrim-muted);
  }
  .you {
    font-family: inherit;
    font-size: var(--fs-small);
    font-weight: 600;
  }
  .standing {
    margin: 2px 0 0;
    font-size: var(--fs-small);
  }
  .badge {
    padding: 2px 8px;
    border-radius: var(--r-sm);
    font-family: var(--font-display);
    font-size: var(--fs-small);
    font-weight: 700;
    white-space: nowrap;
  }
  /* Same pill as a live match card's. */
  .badge.live {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-xs);
    border: 1px solid rgba(74, 222, 128, 0.4);
    background: rgba(74, 222, 128, 0.12);
    color: var(--good);
  }
  .badge.own {
    background: rgba(141, 107, 242, 0.24);
    color: var(--heading);
  }
  .map-choice {
    margin: 10px 0 0;
    font-size: var(--fs-small);
    color: var(--text-muted);
  }
  .map-choice + .maps {
    margin-top: 6px;
  }
  .maps {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-sm);
    margin-top: 10px;
  }
  figure,
  .any {
    display: grid;
    align-items: center;
    margin: 0;
    padding: 5px 10px;
    background: var(--scrim-surface-raised);
    border-radius: var(--r-sm);
    font-family: var(--font-display);
    font-size: var(--fs-body);
    font-weight: 600;
    color: #fff;
  }
  .illustrated,
  .wildcard {
    position: relative;
    width: 128px;
    max-width: 100%;
    min-height: 56px;
    align-items: end;
    isolation: isolate;
  }
  .illustrated img,
  .illustrated::before {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    z-index: -2;
  }
  .illustrated::before {
    content: '';
    z-index: -1;
    background: linear-gradient(165deg, transparent 10%, rgb(12 10 27 / 94%) 90%);
  }
  .illustrated figcaption {
    text-shadow: 0 1px 3px #100d20;
  }
  .any-tile {
    position: absolute;
    right: 10px;
    top: 0;
    font-size: var(--fs-figure);
    font-weight: 700;
    color: var(--line-strong);
    z-index: -1;
  }
  .crunch {
    margin: 6px 0 0;
    padding: 6px 10px;
    border-radius: var(--r-sm);
    background: rgb(252 211 77 / 0.12);
    font-size: var(--fs-body);
    color: var(--gold-text);
  }
  .note {
    margin: 4px 0 0;
    font-size: var(--fs-body);
    color: var(--scrim-muted);
  }

  .picker strong {
    color: #fff;
  }
  .picker {
    display: grid;
    gap: var(--sp-sm);
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--scrim-border);
    font-size: var(--fs-body);
  }
  .choices {
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr);
    align-items: baseline;
    color: var(--text-muted);
  }
  .chips span {
    line-height: 32px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-xs);
  }
  .chip {
    min-height: 38px;
    padding: 6px 11px;
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--scrim-surface-deep);
    color: var(--text-muted);
    font-family: var(--font-display);
    font-size: var(--fs-body);
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    transition:
      background-color 140ms ease,
      border-color 140ms ease;
  }
  .chip:hover {
    border-color: var(--accent-text);
    color: #fff;
  }
  .chip[aria-pressed='true'] {
    background: var(--pick-bg);
    border-color: var(--pick-border);
    color: #fff;
  }
  .chip:focus-visible,
  .offer input:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }

  .foot:empty {
    display: none;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--sp-sm) var(--sp-md);
    margin-top: 12px;
  }
  .hint {
    font-size: var(--fs-small);
  }
  .hint.ok {
    color: var(--teal);
    font-weight: 600;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--sp-sm);
    margin-left: auto;
  }
  .foot > :last-child {
    margin-left: auto;
  }

  .offer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-sm);
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid rgba(236, 228, 248, 0.12);
  }
  .when {
    display: flex;
    align-items: center;
    gap: var(--sp-sm);
    flex-wrap: wrap;
    width: 100%;
    font-size: var(--fs-small);
    font-weight: 600;
    color: var(--teal);
  }
  .offer input {
    flex: 1 1 220px;
    min-width: 0;
  }
  .warn {
    width: 100%;
    margin: 6px 0 0;
    font-size: var(--fs-small);
    color: var(--gold-text, var(--gold));
  }

  @media (max-width: 640px) {
    .card {
      grid-template-columns: minmax(0, 1fr);
      padding: 0 12px 12px;
      background: var(--scrim-surface-raised);
    }
    .card.own {
      background: var(--scrim-surface-raised);
    }
    .card > :is(*, .head, .foot) {
      grid-column: 1;
      grid-row: auto;
    }
    .card > .foot {
      margin-top: 12px;
    }
    .when-col {
      grid-row: auto;
      flex-direction: row;
      flex-wrap: wrap;
      align-items: baseline;
      gap: var(--sp-2xs) var(--sp-sm);
      margin: 0 -12px 12px;
      padding: 10px 12px;
      border-radius: var(--scrim-radius) var(--scrim-radius) 0 0;
      background: var(--scrim-surface);
    }
    .today .when-col {
      background: var(--when-bg);
    }
    .t-start {
      font-size: var(--fs-title);
    }
    .t-local,
    .t-soon {
      margin: 0;
    }
  }
  @media (max-width: 640px) {
    .chip {
      min-height: 40px;
      padding-inline: 7px;
      font-size: var(--fs-small);
    }
    .actions,
    .foot > :last-child {
      width: 100%;
    }
    .actions :global(.btn),
    .foot > :global(.btn) {
      flex: 1;
    }
  }
</style>
