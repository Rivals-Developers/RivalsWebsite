<!--
  Signed-in scrim board: the card board, a quick composer above it and the captain's desk beside it
  (booked scrims, incoming offers, your open requests, sent offers, Undo toast).
-->
<script lang="ts">
  import './board.css'
  import { onMount, tick } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import { Check, Inbox, X } from '@lucide/svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import ScrimChat from './ScrimChat.svelte'
  import TeamBadge from './TeamBadge.svelte'
  import TeamName from './TeamName.svelte'
  import CardBoard from './CardBoard.svelte'
  import QuickPost from './QuickPost.svelte'
  import EditRequest from './EditRequest.svelte'
  import { MAX_OPEN_REQUESTS } from '#lib/scrims/input.ts'
  import {
    SCRIM_THREAD_WINDOW_MS,
    type Offer,
    type ScrimRequest,
    type BookedRequest,
    type ScrimAction,
    type MapOption,
    FALLBACK_MAP_OPTIONS,
    bookableStarts,
    managesBooking,
  } from '#lib/scrims/rules.ts'
  import { canBookOffer, canCancelScrim } from '#lib/scrims/lifecycle.ts'
  import {
    artFor,
    startsIn,
    fmtDay,
    fmtTime,
    offerWhen,
    offerRange,
    fmtLocal,
    fmtWindow,
    formatLabel,
    type Art,
  } from '#lib/scrims/format.ts'
  import { type Board } from './board.svelte'

  let {
    b,
    art,
    mapOptions = FALLBACK_MAP_OPTIONS,
    initialRequestId = null,
  }: { b: Board; art: Art; mapOptions?: MapOption[]; initialRequestId?: string | null } = $props()

  let now = $state(new Date())
  let editor = $state<EditRequest>()
  const editMine = (r: ScrimRequest) => editor?.open(r)
  let actionDialog = $state<HTMLDialogElement>()
  let action = $state.raw<ScrimAction>()
  let notice = $state('')
  let noticeText = $state<HTMLElement>()
  let undoStock = $state<{ label: string; run: () => void } | null>(null)
  let waitingAll = $state(false)
  let sentAll = $state(false)
  let confirmError = $state('')
  let inboxHeading = $state<HTMLHeadingElement>()

  $effect(() => {
    if (b.board.error) {
      notice = ''
      undoStock = null
    }
  })

  $effect(() => {
    // Every time on the board falls on a whole minute, so nothing changes in between. Checked each
    // second, so the minute lands on time even after the tab was asleep.
    const t = setInterval(() => {
      const time = new Date()
      if (Math.floor(+time / 60_000) !== Math.floor(+now / 60_000)) now = time
    }, 1000)
    return () => clearInterval(t)
  })

  const me = $derived(b.board.me)
  const bookings = $derived(
    b.bookings
      .filter((r) => +now < +r.booked.offer.proposed_at + SCRIM_THREAD_WINDOW_MS)
      .sort((x, y) => +x.booked.offer.proposed_at - +y.booked.offer.proposed_at)
  )
  const next = $derived(bookings.find((r) => r.booked.offer.proposed_at > now))
  const tierFor = (at: Date) => {
    const left = +at - +now
    return left <= 0 ? 'live' : left <= 10 * 60_000 ? 'now' : left <= 60 * 60_000 ? 'soon' : 'calm'
  }
  const mine = $derived(b.mine.filter((r) => r.window_end > now))
  const waiting = $derived(
    mine
      .flatMap((r) => r.offers.filter((o) => canBookOffer(r, o, now)).map((o) => ({ r, o })))
      .sort((a, b2) => +a.r.window_end - +b2.r.window_end || +a.o.proposed_at - +b2.o.proposed_at)
  )

  // Offers I can answer; my team's other offers are listed, but aren't mine to be alerted to.
  const toAnswer = $derived(waiting.filter(({ r }) => r.manage !== false).length)

  $effect(() => {
    document.title = toAnswer ? `(${toAnswer}) Scrim finder` : 'Scrim finder'
    return () => (document.title = 'Scrim finder')
  })

  const actionError = $derived.by(() => {
    if (action?.kind === 'accept' && !canBookOffer(action.request, action.offer, now)) {
      if (action.request.status !== 'open' || action.request.window_end <= now)
        return 'This request has closed.'
      if (action.offer.proposed_at <= now) return 'The offered time has passed.'
      return 'This offer is no longer available.'
    }
    if (action?.kind === 'cancel' && !canCancelScrim(action.request, now)) {
      return action.request.booked
        ? 'This scrim has started and can no longer be cancelled.'
        : 'This booking is no longer available.'
    }
    return ''
  })

  const offers = $derived(
    b.board.sent
      .slice()
      .reverse()
      .map(({ requestId, offer }) => {
        const request = b.board.requests.find((r) => r.id === requestId)!
        const status =
          offer.status === 'pending' && (request.status !== 'open' || request.window_end <= now)
            ? ('closed' as const)
            : offer.status
        return { request, offer, status }
      })
  )
  const sent = $derived(offers.filter((entry) => entry.status === 'pending'))
  const sentByRequest = $derived.by(() => {
    const map = new SvelteMap<string, Offer>()
    for (const entry of sent) map.set(entry.request.id, entry.offer)
    return map
  })
  const shownWaiting = $derived(waitingAll ? waiting : waiting.slice(0, 3))
  const shownSent = $derived(sentAll ? sent : sent.slice(0, 5))
  const resolved = $derived(offers.filter(({ status }) => status !== 'pending').slice(0, 5))
  const outgoingLabels = {
    pending: 'Waiting',
    accepted: 'Booked',
    declined: 'Declined',
    cancelled: 'Cancelled',
    closed: 'Closed',
  }
  const postLimit = $derived(mine.length >= 3)
  const thumb = (m: string | undefined) => artFor(art, m)
  const open = $derived(
    b.open.filter((r) => r.team.id === me.id || bookableStarts(r, now).length > 0)
  )

  onMount(async () => {
    const id = new URL(window.location.href).searchParams.get('request')
    if (!id) return
    if (!open.some((r) => r.id === id)) {
      await announce('That request is no longer available to offer on. Choose another opponent.')
    }
  })

  const actionLabels = {
    accept: 'Book scrim',
    decline: 'Decline offer',
    withdraw: 'Withdraw request',
    cancel: 'Cancel scrim',
    'withdraw-offer': 'Withdraw offer',
  }
  const opponent = (r: ScrimRequest) =>
    r.booked && r.team.id === me.id ? r.booked.offer.team : r.team

  async function confirm(nextAction: ScrimAction) {
    confirmError = ''
    action = nextAction
    await tick()
    actionDialog?.showModal()
  }

  function restoreActionFocus() {
    const wasAccept = action?.kind === 'accept'
    action = undefined
    if (document.activeElement === document.body && wasAccept) {
      inboxHeading?.focus()
    }
  }

  async function announce(message: string, undo?: { label: string; run: () => void }) {
    notice = ''
    undoStock = null
    await tick()
    notice = message
    undoStock = undo ?? null
  }

  async function resendOffer(
    rid: string,
    atMs: number,
    note: string,
    teamName: string,
    blocks?: number
  ) {
    const code = await b.sendOffer(rid, new Date(atMs), note, blocks)
    if (code === 'failed') {
      notice = ''
      undoStock = null
      return
    }
    if (code !== 'sent') {
      await announce(
        code === 'elapsed'
          ? 'That time has passed. The offer was not re-sent.'
          : 'That time is no longer available. The offer was not re-sent.'
      )
      return
    }
    const entry = b.board.sent.find(
      (s) => s.requestId === rid && s.offer.status === 'pending' && +s.offer.proposed_at === atMs
    )
    await announce(`Offer re-sent to ${teamName}.`, {
      label: 'Undo',
      run: () => void withdrawSent(rid, entry?.offer.id, atMs, note, teamName),
    })
  }

  async function withdrawSent(
    rid: string,
    offerId: string | undefined,
    atMs: number,
    note: string,
    teamName: string
  ) {
    const entry = b.board.sent.find(
      (s) =>
        s.requestId === rid &&
        s.offer.status === 'pending' &&
        (offerId !== undefined ? s.offer.id === offerId : +s.offer.proposed_at === atMs)
    )
    if (!entry) {
      await announce('That offer is no longer available to withdraw.')
      return
    }
    if (!(await b.withdrawOffer(rid, entry.offer.id))) {
      notice = ''
      undoStock = null
      return
    }
    await announce(`Offer to ${teamName} withdrawn.`, {
      label: 'Undo',
      run: () =>
        void resendOffer(rid, atMs, entry.offer.note || note, teamName, entry.offer.block_count),
    })
  }

  async function announceAndFocus(message: string, undo?: { label: string; run: () => void }) {
    await announce(message, undo)
    await tick()
    if (document.activeElement === document.body) noticeText?.focus({ preventScroll: true })
  }

  async function refusedMove(fallback: string) {
    if (b.board.error) {
      notice = ''
      undoStock = null
    } else await announce(fallback)
  }

  async function declineOffer(request: ScrimRequest, offer: Offer) {
    if (b.board.pending) return
    const snap = { id: offer.id, teamName: offer.team.name }
    if (!(await b.decline(request.id, offer.id))) {
      await refusedMove('That offer is no longer available to decline.')
      return
    }
    await announceAndFocus(`Declined the offer from ${snap.teamName}.`, {
      label: 'Undo',
      run: () => void restoreDeclined(request.id, snap),
    })
  }

  async function restoreDeclined(rid: string, snap: { id: string; teamName: string }) {
    if (!(await b.undoDecline(rid, snap.id))) {
      await refusedMove(
        'That offer can no longer be restored. Its time may have passed or the request closed.'
      )
      return
    }
    await announceAndFocus(`Offer from ${snap.teamName} restored.`, {
      label: 'Undo',
      run: () => {
        const fresh = b.board.requests
          .find((r) => r.id === rid)
          ?.offers.find((o) => o.id === snap.id)
        const req = b.board.requests.find((r) => r.id === rid)
        if (req && fresh) void declineOffer(req, fresh)
      },
    })
  }

  type WithdrawnSnap = {
    start: number
    end: number
    map_count: number
    maps: string[]
    note: string
    time_crunch: string
    label: string
  }

  async function withdrawMine(request: ScrimRequest) {
    if (b.board.pending) return
    const pendingOffers = request.offers.filter((offer) => canBookOffer(request, offer, now))
    if (pendingOffers.length) {
      await confirm({ kind: 'withdraw', request })
      return
    }
    const snap: WithdrawnSnap = {
      start: +request.window_start,
      end: +request.window_end,
      map_count: request.map_count,
      maps: [...request.maps],
      note: request.note,
      time_crunch: request.time_crunch,
      label: fmtWindow(request.window_start, request.window_end),
    }
    if (!(await b.withdraw(request.id))) {
      await refusedMove('That request is no longer available to withdraw.')
      return
    }
    await announceAndFocus(`Withdrew your request for ${snap.label}.`, {
      label: 'Undo',
      run: () => void repostWithdrawn(snap),
    })
  }

  async function repostWithdrawn(snap: WithdrawnSnap) {
    if (snap.end <= Date.now()) {
      await announce('That window has ended. The request was not restored.')
      return
    }
    const ok = await b.post({
      start: new Date(snap.start),
      end: new Date(snap.end),
      map_count: snap.map_count,
      maps: snap.maps,
      note: snap.note,
      time_crunch: snap.time_crunch,
    })
    if (!ok) {
      await refusedMove('That window could not be reposted. Post it again from the board.')
      return
    }
    await announceAndFocus(`Request reposted for ${snap.label}.`, {
      label: 'Undo',
      run: () => void withdrawReposted(snap),
    })
  }

  async function withdrawReposted(snap: WithdrawnSnap) {
    const fresh = b.board.requests.find(
      (r) =>
        r.team.id === me.id &&
        r.status === 'open' &&
        +r.window_start === snap.start &&
        +r.window_end === snap.end
    )
    if (!fresh) {
      await announce('That reposted request is no longer available to withdraw.')
      return
    }
    await withdrawMine(fresh)
  }

  async function applyAction() {
    if (!action || b.board.pending) return
    confirmError = ''
    const { request } = action
    let ok: boolean
    let result: string
    switch (action.kind) {
      case 'accept':
        result = `Booked with ${action.offer.team.name} at ${offerWhen(action.offer)}.`
        ok = await b.accept(request.id, action.offer.id)
        break
      case 'cancel':
        if (!request.booked) return
        result = `Cancelled the scrim with ${opponent(request).name} at ${offerWhen(request.booked.offer)}.`
        ok = await b.cancel(request.id)
        break
      case 'withdraw':
        result = `Withdrew your request for ${fmtWindow(request.window_start, request.window_end)}.`
        ok = await b.withdraw(request.id)
        break
      default:
        return
    }
    if (!ok) {
      confirmError = b.board.error ?? 'That change is no longer available. Go back and try again.'
      return
    }
    actionDialog?.close()
    await announce(result)
    await tick()
    if (document.activeElement === document.body) noticeText?.focus({ preventScroll: true })
  }

  async function onOffer(request: ScrimRequest, when: Date, blocks: number) {
    await announce(
      `Offer sent to ${request.team.name} for ${offerWhen({ proposed_at: when, block_count: blocks })}.`,
      {
        label: 'Undo',
        run: () => void withdrawSent(request.id, undefined, +when, '', request.team.name),
      }
    )
    await tick()
    if (document.activeElement === document.body) noticeText?.focus({ preventScroll: true })
  }

  async function onPosted(n: number) {
    await announce(`${n === 1 ? 'Request' : `${n} requests`} posted. Waiting for offers.`)
    if (document.activeElement === document.body) noticeText?.focus({ preventScroll: true })
  }
</script>

{#snippet threadAction(request: BookedRequest)}
  <div class="rc-thread" aria-live="polite">
    {#if !managesBooking(request, me.id)}
      <p class="muted">
        Booked vs {opponent(request).name}. A captain or whoever set this up handles the lobby.
      </p>
    {:else}
      {#if request.booked?.offer.chat}{#key request.booked.offer.id}<ScrimChat
            offerId={request.booked.offer.id}
            team={opponent(request).name}
          />{/key}{/if}
      {#if request.booked?.threadUrl}
        <a
          class="btn btn-sm"
          href={request.booked.threadUrl}
          target="_blank"
          rel="noopener noreferrer">Open Discord thread</a
        >
        <p class="muted">
          Booked vs {opponent(request).name}. Sort out the lobby in your private thread in #scrims.
        </p>
      {:else if request.booked?.thread === 'ready' || request.booked?.thread === 'manual'}
        <a
          class="btn btn-sm"
          href="https://discord.gg/JpTYg2662C"
          target="_blank"
          rel="noopener noreferrer">Open league Discord</a
        >
        <p class="muted">
          Booked vs {opponent(request).name}. Find their captain in the league Discord to
          coordinate.
        </p>
      {:else if request.booked?.thread === 'creating'}
        <span class="tag tag-wait">Creating thread…</span>
      {:else if request.booked?.thread === 'failed'}
        <p>Your scrim is booked, but the Discord thread couldn’t be created.</p>
        <a
          class="btn btn-sm"
          href="https://discord.gg/JpTYg2662C"
          target="_blank"
          rel="noopener noreferrer">Open league Discord</a
        >
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet withdrawOfferBtn(request: ScrimRequest, offer: Offer)}
  <button
    type="button"
    class="btn btn-sm btn-ghost"
    disabled={!!b.board.pending}
    onclick={() =>
      withdrawSent(request.id, offer.id, +offer.proposed_at, offer.note, request.team.name)}
    >Withdraw<span class="sr-only"> offer to {request.team.name}</span></button
  >
{/snippet}

{#snippet deskPanel(go: (view: 'browse' | 'post') => void)}
  <div class="rc-desk" id="scrim-desk">
    {#if bookings.length}
      <section class="rc-box rc-scrims" aria-labelledby="scrim-booked-title">
        <div class="rc-desk-head">
          <h2 id="scrim-booked-title">
            Your scrims <span class="rc-n rc-n-booked num">{bookings.length}</span>
          </h2>
        </div>
        {#each bookings as r (r.id)}
          {const o = $derived(r.booked.offer)}
          {const started = $derived(o.proposed_at <= now)}
          {const opp = $derived(opponent(r))}
          {const img = $derived(thumb(r.maps[0]))}
          {const label = $derived(r === next ? 'Next scrim' : 'Upcoming scrim')}
          <section
            class="rc-hero"
            style:--art={img ? `url(${img})` : null}
            aria-label={started ? 'Current scrim' : label}
            data-tier={tierFor(o.proposed_at)}
          >
            <p class="rc-hero-label">
              <span class="rc-tab">{started ? 'Live' : label}</span>
              <span class="num" title={fmtLocal(o.proposed_at) || undefined}>{offerWhen(o)}</span>
              {#if !started}<span class="muted">{startsIn(o.proposed_at, now)}</span>{/if}
            </p>
            <div class="rc-versus">
              <span class="rc-team"
                ><TeamBadge team={me} size={22} /><b><TeamName team={me} /></b></span
              >
              <span class="muted">vs</span>
              <span class="rc-team"
                ><TeamBadge team={opp} size={22} /><b><TeamName team={opp} /></b></span
              >
            </div>
            <p class="muted rc-hero-sub">
              {formatLabel({ map_count: o.block_count ?? r.map_count })}{r.maps.length &&
              (!o.block_count || o.block_count === r.map_count)
                ? `, ${r.maps.join(', ')}`
                : ''}
            </p>
            <div class="rc-hero-actions">
              {@render threadAction(r)}
            </div>
            {#if managesBooking(r, me.id) && canCancelScrim(r, now)}
              <button
                type="button"
                class="btn btn-sm btn-ghost btn-danger rc-hero-cancel"
                disabled={!!b.board.pending}
                onclick={() => confirm({ kind: 'cancel', request: r })}
                >Cancel scrim<span class="sr-only"> with {opp.name}</span></button
              >
            {/if}
          </section>
        {/each}
      </section>
    {/if}

    <section class="rc-box" aria-label="Offers and requests">
      {#if postLimit}
        <p class="muted rc-limit-note">
          {MAX_OPEN_REQUESTS} of {MAX_OPEN_REQUESTS} requests open. Withdraw one to post again.
        </p>
      {/if}
      {#if b.board.draftsBlocked}
        <p class="muted rc-limit-note">
          Draft saving is off in this browser. Drafts won’t survive a reload.
        </p>
      {/if}

      <div class="rc-desk-head" id="scrim-inbox">
        <h2 bind:this={inboxHeading} tabindex="-1">
          Incoming offers
          <span class={['rc-n num', { 'rc-zero': !waiting.length }]}>{waiting.length}</span>
        </h2>
      </div>
      {#if !waiting.length}
        <EmptyState
          size="sm"
          icon={Inbox}
          title="No offers yet"
          fill={!mine.length && !sent.length && !resolved.length}
          text={mine.length
            ? `${mine.length === 1 ? 'Your open window is' : `Your ${mine.length} open windows are`} on the board. Offers land here as teams send them.`
            : 'Post a time and other teams can offer to play you, or send an offer yourself from the board.'}
        >
          {#snippet actions()}
            {#if mine.length}
              <button type="button" onclick={() => go('browse')}>See the board</button>
            {:else}
              <button type="button" class="is-primary" onclick={() => go('post')}
                >Post your time</button
              >
              <button type="button" onclick={() => go('browse')}>Browse windows</button>
            {/if}
          {/snippet}
        </EmptyState>
      {/if}
      {#if waiting.length > 3 && !waitingAll}
        <p class="muted">Soonest to expire first.</p>
      {/if}
      {#each shownWaiting as { r, o } (o.id)}
        <div class="rc-ask">
          <span class="num rc-ask-time"
            >{offerRange(o.proposed_at, o.block_count)} <small>CT</small></span
          >
          <div class="rc-ask-main">
            <span class="rc-row"
              ><TeamBadge team={o.team} size={20} /><b><TeamName team={o.team} /></b></span
            >
            <span class="muted">
              {fmtDay(o.proposed_at)}, {formatLabel({
                map_count: o.block_count ?? r.map_count,
              })}{fmtLocal(o.proposed_at) ? `, ${fmtLocal(o.proposed_at)}` : ''}{o.note
                ? `, “${o.note}”`
                : ''}
            </span>
          </div>
          {#if r.manage === false}
            <span class="muted">A captain or whoever posted this can answer.</span>
          {:else}
            <div class="rc-row">
              {#if o.chat}<ScrimChat offerId={o.id} team={o.team.name} />{/if}
              <button
                type="button"
                class="btn btn-sm btn-primary"
                disabled={!!b.board.pending}
                aria-label="Book scrim with {o.team.name}"
                onclick={() => confirm({ kind: 'accept', request: r, offer: o })}>Book scrim</button
              >
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                disabled={!!b.board.pending}
                aria-label="Decline {o.team.name}"
                onclick={() => declineOffer(r, o)}>Decline</button
              >
            </div>
          {/if}
        </div>
      {/each}
      {#if waiting.length > 3}
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          aria-expanded={waitingAll}
          onclick={() => (waitingAll = !waitingAll)}
          >{waitingAll ? 'Show fewer offers' : `Show all ${waiting.length} offers`}</button
        >
      {/if}

      {#if mine.length}
        <h3 class="rc-section">Your requests ({mine.length} of {MAX_OPEN_REQUESTS})</h3>
        {#each mine as r (r.id)}
          {const pending = $derived(r.offers.filter((offer) => canBookOffer(r, offer, now)).length)}
          <div class="rc-line">
            <div class="rc-line-copy">
              <p>{fmtWindow(r.window_start, r.window_end)}</p>
              <p class="muted">
                {formatLabel(r)}, {r.maps.length ? r.maps.join(', ') : 'Any map'}, {pending
                  ? `${pending} ${pending === 1 ? 'offer' : 'offers'}`
                  : 'Waiting'}
              </p>
              {#if r.note}<p class="rc-note">{r.note}</p>{/if}
            </div>
            {#if r.manage !== false}
              <button
                type="button"
                class="btn btn-sm btn-ghost"
                onclick={() => editMine(r)}
                disabled={!!b.board.pending}
                >Edit<span class="sr-only">
                  request {fmtWindow(r.window_start, r.window_end)}</span
                ></button
              >
              <button
                type="button"
                class="btn btn-sm btn-ghost btn-danger"
                onclick={() => withdrawMine(r)}
                disabled={!!b.board.pending}
                >Withdraw<span class="sr-only">
                  request {fmtWindow(r.window_start, r.window_end)}</span
                ></button
              >
            {/if}
          </div>
        {/each}
      {/if}

      {#if sent.length || resolved.length}
        <h3 class="rc-section">Your offers ({sent.length} waiting)</h3>
        {#each shownSent as { request, offer } (offer.id)}
          <div class="rc-line">
            <div class="rc-line-copy" title={fmtLocal(offer.proposed_at) || undefined}>
              <p><TeamName team={request.team} />: {offerWhen(offer)}</p>
              <small class="muted rc-offer-hint">
                Expires {fmtTime(request.window_end)} CT
              </small>
            </div>
            <span class="rc-row">
              <span class="tag tag-wait"
                >{offer.proposed_at <= now ? 'Time passed' : 'Waiting'}</span
              >
              {#if offer.manage !== false}
                {#if offer.chat}<ScrimChat offerId={offer.id} team={request.team.name} />{/if}
                {@render withdrawOfferBtn(request, offer)}
              {/if}
            </span>
          </div>
        {/each}
        {#if sent.length > 5}
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            aria-expanded={sentAll}
            onclick={() => (sentAll = !sentAll)}
            >{sentAll ? 'Show fewer sent offers' : `Show all ${sent.length} sent offers`}</button
          >
        {/if}
        {#each resolved as { request, offer, status } (offer.id)}
          <div class="rc-line rc-answered">
            <span class="rc-line-copy" title={fmtLocal(offer.proposed_at) || undefined}
              ><TeamName team={request.team} />: {offerWhen(offer)}</span
            >
            <span class={['tag', { 'tag-on': status === 'accepted' }]}
              >{outgoingLabels[status]}</span
            >
          </div>
        {/each}
      {/if}
    </section>
  </div>
{/snippet}

<div class="proto rc rc-shell">
  <CardBoard
    requests={open}
    {art}
    {now}
    board={b}
    signedIn={true}
    {sentByRequest}
    {initialRequestId}
    {onOffer}
    onWithdrawOffer={(req, off) =>
      withdrawSent(req.id, off.id, +off.proposed_at, off.note, req.team.name)}
    onWithdrawMine={withdrawMine}
    desk={deskPanel}
    deskBadge={toAnswer ? { n: toAnswer, alert: true } : { n: bookings.length, alert: false }}
  >
    {#snippet composer()}
      <QuickPost
        {b}
        {now}
        {mapOptions}
        {onPosted}
        onWithdrawMine={withdrawMine}
        onEditMine={editMine}
      />
    {/snippet}
  </CardBoard>

  <div
    class={[
      'rc-feedback',
      {
        'rc-feedback-open': !!notice || (!!b.board.error && !action),
        'rc-feedback-error': !notice && !!b.board.error && !action,
      },
    ]}
  >
    {#if notice}<Check size={16} aria-hidden="true" />{:else if b.board.error && !action}<X
        size={16}
        aria-hidden="true"
      />{/if}
    <p role="status" bind:this={noticeText} tabindex="-1" class={{ 'sr-only': !notice }}>
      {notice || ''}
    </p>
    <p role="alert" class={{ 'sr-only': !!notice || !b.board.error || !!action }}>
      {!notice && !action && b.board.error ? b.board.error : ''}
    </p>
    {#if notice && undoStock}
      <button type="button" class="btn btn-sm" onclick={() => undoStock?.run()}
        >{undoStock.label}</button
      >
    {/if}
    {#if notice || (b.board.error && !action)}
      <button
        type="button"
        class="btn btn-sm btn-ghost"
        aria-label="Dismiss notification"
        onclick={() => {
          notice = ''
          undoStock = null
          b.board.error = ''
        }}><X size={16} /></button
      >
    {/if}
  </div>

  <dialog
    class="post-dialog rc-confirm"
    bind:this={actionDialog}
    aria-labelledby="scrim-action-title"
    onclose={restoreActionFocus}
  >
    {#if action}
      {const r = $derived(action.request)}
      <form
        onsubmit={(event) => {
          event.preventDefault()
          void applyAction()
        }}
      >
        <div class="rc-confirm-head">
          <h2 id="scrim-action-title">{actionLabels[action.kind]}</h2>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            aria-label="Close dialog"
            onclick={() => actionDialog?.close()}><X size={16} /></button
          >
        </div>
        {#if 'offer' in action}
          {const offer = $derived(action.offer)}
          <p><b>{offer.team.name}</b>: {offerWhen(offer)}</p>
          {#if action.kind === 'accept' && !actionError}
            <div class="rc-request-summary">
              {#if offer.block_count && offer.block_count < r.map_count}<p>
                  Booking this shorter offer closes the whole request.
                </p>{/if}
              <p><b>Your request</b>: {fmtWindow(r.window_start, r.window_end)}</p>
              <p>{formatLabel(r)}, {r.maps.length ? r.maps.join(', ') : 'Any map'}</p>
              {#if r.note}<p class="rc-note">{r.note}</p>{/if}
            </div>
            {const others = $derived(
              r.offers.filter((o) => o.id !== offer.id && canBookOffer(r, o, now)).length
            )}
            {#if others}<p class="muted">
                {new Intl.PluralRules('en').select(others) === 'one'
                  ? 'Booking will decline the other offer on this window.'
                  : `Booking will decline the other ${others} offers on this window.`}
              </p>{/if}
            {const clashing = $derived(
              b.bookings.find(
                (bk) => Math.abs(+bk.booked.offer.proposed_at - +offer.proposed_at) < 2 * 3600_000
              )
            )}
            {#if clashing}
              <p class="rc-warning" role="status">
                Within 2 hours of your booked scrim vs {opponent(clashing).name} at {fmtTime(
                  clashing.booked.offer.proposed_at
                )} CT ({clashing.booked.offer.block_count ?? clashing.map_count}
                {(clashing.booked.offer.block_count ?? clashing.map_count) === 1 ? 'map' : 'maps'}).
              </p>
            {/if}
          {/if}
        {:else if action.kind === 'cancel' && r.booked}
          <p><b>{opponent(r).name}</b>: {offerWhen(r.booked.offer)}</p>
          {#if !actionError}<p class="muted">
              {r.window_end > now
                ? 'The original request will reopen for offers.'
                : 'The original request’s window has ended, so it stays closed.'}
            </p>{/if}
        {:else if action.kind === 'withdraw'}
          {const pendingCount = $derived(r.offers.filter((o) => canBookOffer(r, o, now)).length)}
          <p><b>{fmtWindow(r.window_start, r.window_end)}</b></p>
          <p class="muted">
            {pendingCount === 1
              ? 'Withdrawing this request will decline 1 pending offer.'
              : `Withdrawing this request will decline ${pendingCount} pending offers.`}
          </p>
        {/if}
        {#if actionError}<p class="rc-warning" role="alert">{actionError}</p>{/if}
        {#if confirmError}<p class="rc-warning" role="alert">{confirmError}</p>{/if}
        <div class="rc-confirm-buttons">
          <button type="button" class="btn" onclick={() => actionDialog?.close()}>Go back</button>
          <button
            class={[
              'btn',
              { 'btn-primary': action.kind === 'accept', 'btn-danger': action.kind !== 'accept' },
            ]}
            disabled={!!actionError || !!b.board.pending}
            aria-busy={!!b.board.pending}
            >{b.board.pending
              ? action.kind === 'accept'
                ? 'Booking…'
                : action.kind === 'cancel'
                  ? 'Cancelling…'
                  : 'Withdrawing…'
              : actionLabels[action.kind]}</button
          >
        </div>
      </form>
    {/if}
  </dialog>
</div>

<EditRequest bind:this={editor} {b} {mapOptions} />
