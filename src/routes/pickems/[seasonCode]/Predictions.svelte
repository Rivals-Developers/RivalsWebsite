<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'

  import { resolve } from '$app/paths'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { formatMatchTime } from '#lib/format/match-time.ts'
  import {
    EMPTY_POOL,
    START_POINTS,
    WEEKLY_POINTS,
    formatMultiplier,
    multiplier,
    poolWith,
    settle,
    sideOf,
    walletOf,
    type Prediction,
  } from '#lib/predictions.ts'
  import { FREE_MATCH_NOTICE_HOURS, type RollingSlot } from '#lib/rolling-pickems.ts'
  import type { PickemTeam } from '#lib/pickems.ts'
  import type { PredictionBook } from './prediction-book.svelte.ts'
  import type { PageData } from './$types'

  interface Props {
    display: NonNullable<PageData['rolling']>
    season: PageData['season']
    heading: string
    me: PageData['me']
    book: PredictionBook
    /** The Playoffs | Regular season switch, when the season has both. */
    tabs?: Snippet
  }

  let { display: data, season, heading, me, book, tabs }: Props = $props()

  // Ticks so a match locks on screen when it starts, without a reload.
  let now = $state(untrack(() => data.now))
  onMount(() => {
    now = Date.now()
    const timer = setInterval(() => (now = Date.now()), 15_000)
    return () => clearInterval(timer)
  })

  const regularSlots = $derived(data.slots.filter((s) => s.kind !== 'stage'))
  const slots = $derived<RollingSlot[]>(
    // Swiss, LCQ and Grudge Match picks are made on their own brackets.
    regularSlots.map((s) =>
      s.state === 'open' && s.startAt && Date.parse(s.startAt) <= now
        ? { ...s, state: 'locked' }
        : s
    )
  )
  const teamById = $derived(new Map((data.teams as PickemTeam[]).map((t) => [t.id, t])))
  const ownTeams = $derived(new Set(data.myTeamIds))

  const points = (value: number) => value.toLocaleString('en-US')

  // ---- Putting points on a team ----

  const wallet = $derived(walletOf(slots, book.pools, book.mine, data.given))

  let draft = $state<{ key: string; teamId: string; points: number | null } | null>(null)

  function choose(slot: RollingSlot, teamId: string) {
    book.message = null
    const placed = book.on(slot.key)
    draft = {
      key: slot.key,
      teamId,
      points: draft?.key === slot.key ? draft.points : (placed?.points ?? null),
    }
  }

  /** Free points, with those already on this match counted as free. */
  const spendableOn = (slot: RollingSlot) =>
    Math.max(0, wallet.available + (book.on(slot.key)?.points ?? 0))

  /** What a prediction would come back as, with its own points in the pool. */
  function payout(slot: RollingSlot, teamId: string, amount: number): number {
    const placed = book.on(slot.key)
    const before = placed && { side: sideOf(slot, placed.teamId)!, points: placed.points }
    const side = sideOf(slot, teamId)!
    const pool = poolWith(book.pools[slot.key] ?? EMPTY_POOL, before, { side, points: amount })
    return Math.round(amount * multiplier(pool, side))
  }

  async function save(slot: RollingSlot, teamId: string | null, amount: number) {
    if (await book.save(slot.key, teamId, amount)) draft = null
  }

  // ---- Whose predictions are on screen ----

  let viewing = $state<{ id: string; name: string } | null>(null)
  let theirs = $state.raw<Prediction[] | null>(null)
  let loadError = $state<string | null>(null)
  const shown = $derived(
    new Map((viewing ? (theirs ?? []) : book.mine).map((p) => [p.slotKey, p] as const))
  )
  const canPredict = $derived(data.viewer.canEdit && !viewing)

  async function view(user: { id: string; name: string } | null) {
    viewing = user && user.id !== me?.id ? user : null
    theirs = null
    loadError = null
    book.message = null
    draft = null
    if (!viewing) return
    // Only started matches can be shown for someone else.
    list = 'played'
    const { id } = viewing
    try {
      const response = await fetch(`/api/pickems/${season.id}/predictions/${id}`)
      if (!response.ok) throw new Error()
      const loaded = (await response.json()) as Prediction[]
      if (viewing?.id === id) theirs = loaded
    } catch {
      if (viewing?.id === id) loadError = 'Could not load these predictions. Try again.'
    }
  }

  // ---- What is listed ----

  let list = $state<'open' | 'played'>(
    untrack(() => (regularSlots.some((s) => s.state === 'open') ? 'open' : 'played'))
  )
  let teamFilter = $state('')
  let hidePlaced = $state(false)

  const teamOptions = $derived([
    { value: '', label: 'All teams' },
    ...[...teamById.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ value: t.id, label: t.name })),
  ])

  const openSlots = $derived(slots.filter((s) => s.state === 'open'))

  type Section = { key: string; title: string; note?: string; slots: RollingSlot[] }

  const startMs = (s: RollingSlot) => (s.startAt ? Date.parse(s.startAt) : 0)

  const sections = $derived.by<Section[]>(() => {
    const listed = slots.filter(
      (s) =>
        (!teamFilter || s.teamAId === teamFilter || s.teamBId === teamFilter) &&
        (list === 'played' || !hidePlaced || !book.on(s.key))
    )
    const of = (key: string, title: string, within: RollingSlot[], note?: string): Section => ({
      key,
      title,
      note,
      slots: within,
    })
    if (list === 'open') {
      const open = listed.filter((s) => s.state === 'open')
      const untimed = open.filter((s) => !s.startAt)
      return [
        of(
          'timed',
          'Coming up',
          open.filter((s) => s.startAt).sort((a, b) => startMs(a) - startMs(b))
        ),
        of(
          'free',
          'Free schedule, no time yet',
          untimed.filter((s) => s.kind === 'free')
        ),
        ...[...new Set(untimed.filter((s) => s.groupKey).map((s) => s.groupKey))].map((group) =>
          of(
            `g:${group}`,
            group,
            untimed.filter((s) => s.groupKey === group),
            'No time yet'
          )
        ),
      ].filter((s) => s.slots.length > 0)
    }
    const done = listed.filter((s) => s.state !== 'open').sort((a, b) => startMs(b) - startMs(a))
    const weeks = [...new Set(done.map((s) => s.week))]
      .filter((w) => w !== null)
      .sort((a, b) => b - a)
    return [
      of(
        'locked',
        'Locked, no result yet',
        done.filter((s) => s.state === 'locked')
      ),
      ...weeks.map((w) =>
        of(
          `w:${w}`,
          `Week ${w}`,
          done.filter((s) => s.week === w)
        )
      ),
      of(
        'unweeked',
        'Results',
        done.filter((s) => s.state === 'final' && s.week === null)
      ),
      of(
        'void',
        'No result, points returned',
        done.filter((s) => s.state === 'void')
      ),
    ].filter((s) => s.slots.length > 0)
  })

  // ---- Board ----

  let boardKey = $state('total')
  const boardOptions = $derived([
    { value: 'total', label: 'Whole season' },
    ...data.boards.weeks.map((w) => ({ value: String(w.week), label: `Week ${w.week}` })),
  ])
  const board = $derived(
    boardKey === 'total'
      ? data.boards.total
      : (data.boards.weeks.find((w) => String(w.week) === boardKey)?.entries ?? [])
  )

  const shownId = $derived(viewing?.id ?? me?.id ?? null)
  const shownRow = $derived(data.boards.total.find((e) => e.user.id === shownId) ?? null)

  const isFinal = $derived(data.event.status === 'scored')
  const statusText = $derived(
    data.preview
      ? 'Preview only'
      : isFinal
        ? 'Final'
        : data.event.status === 'open'
          ? 'Predictions open'
          : 'Predictions locked'
  )

  const teamName = (id: string) => teamById.get(id)?.name ?? 'Unknown team'
  const teamTag = (id: string) => teamById.get(id)?.tag ?? teamName(id)

  /** "locks in 2h 5m" inside a day; the date says enough before that. */
  function lockCountdown(slot: RollingSlot): string | null {
    const left = startMs(slot) - now
    if (slot.state !== 'open' || !slot.startAt || left > 86_400_000) return null
    const minutes = Math.max(1, Math.ceil(left / 60_000))
    const hours = Math.floor(minutes / 60)
    return hours > 0 ? `Locks in ${hours}h ${minutes % 60}m` : `Locks in ${minutes}m`
  }

  /** What a started match won or cost whoever is on screen. */
  function resultNote(slot: RollingSlot): string {
    const placed = shown.get(slot.key)
    if (!placed) return ''
    const { result, returned } = settle(slot, placed, book.pools[slot.key])
    if (result === 'open') return ''
    if (result === 'refunded') return 'Returned'
    const change = returned - placed.points
    return `${change < 0 ? '−' : '+'}${points(Math.abs(change))}`
  }
</script>

<div class="page-content rp-wrap">
  <div class="sheet">
    <header class="rp-head">
      <div class="min-w-0">
        <p class="rp-eyebrow">{season.name}</p>
        <h1 class="rp-title">{heading}</h1>
        <p class="rp-meta">
          {data.preview
            ? 'Draft preview: only admins can see this page until predictions are opened.'
            : `Everyone starts with ${points(START_POINTS)} points and gets ${WEEKLY_POINTS} more each week. The fewer points on a team, the more it pays.`}
        </p>
      </div>
      {#if !data.viewer.isLoggedIn && data.event.status === 'open'}
        <a class="rp-login" href={resolve('/auth/login')}>Log in to predict</a>
      {:else}
        <span class="rp-status">{statusText}</span>
      {/if}
    </header>

    {@render tabs?.()}

    <div class="rp-strip">
      {#if viewing}
        {@render cell(`${viewing.name}'s points`, shownRow ? points(shownRow.points) : '—')}
      {:else}
        {@render cell('Points to use', me ? points(Math.max(0, wallet.available)) : '—')}
        {@render cell('On matches now', me ? points(wallet.inPlay) : '—')}
      {/if}
      {@render cell(
        'Rank',
        shownRow ? String(shownRow.rank) : '—',
        shownRow ? `of ${data.boards.total.length}` : ''
      )}
      {@render cell(
        'Predictions won',
        shownRow?.decided ? String(shownRow.won) : '—',
        shownRow?.decided ? `of ${shownRow.decided}` : ''
      )}
      {#if viewing}
        {@render cell('Still open', String(openSlots.length), 'matches')}
      {/if}
    </div>

    <div class="rp-body">
      <div class="rp-main">
        {#if viewing}
          <div class="rp-viewing">
            <span>
              Viewing {viewing.name}'s predictions. Matches that haven't started stay hidden.
            </span>
            <button type="button" class="rp-link" onclick={() => view(null)}>
              {me ? 'Back to mine' : 'Close'}
            </button>
          </div>
          {#if loadError}<p class="rp-viewing rp-bad" role="alert">{loadError}</p>{/if}
        {/if}

        <div class="rp-tools">
          {#if !viewing}
            <div class="rp-seg" role="group" aria-label="Matches shown">
              <button
                type="button"
                class={{ 'rp-seg-on': list === 'open' }}
                aria-pressed={list === 'open'}
                onclick={() => (list = 'open')}
              >
                Open
              </button>
              <button
                type="button"
                class={{ 'rp-seg-on': list === 'played' }}
                aria-pressed={list === 'played'}
                onclick={() => (list = 'played')}
              >
                Started
              </button>
            </div>
          {/if}
          <div class="rp-filter">
            <CustomSelect
              options={teamOptions}
              value={teamFilter}
              compact={true}
              onSelect={(value) => (teamFilter = value)}
            />
          </div>
          {#if list === 'open' && canPredict}
            <label class="rp-check">
              <input type="checkbox" bind:checked={hidePlaced} /> Hide predicted
            </label>
          {/if}
          <span
            class={['rp-message', { 'rp-bad': book.message?.bad }]}
            role="status"
            aria-live="polite"
          >
            {book.saving ? 'Saving…' : (book.message?.text ?? '')}
          </span>
        </div>

        {#each sections as section (section.key)}
          <div class="sheet-head">
            <span class="sheet-title">{section.title}</span>
            <span class="sheet-note">
              {section.slots.length}
              {section.slots.length === 1 ? 'match' : 'matches'}{section.note
                ? ` · ${section.note}`
                : ''}
            </span>
          </div>
          <div class="rp-list">
            {#each section.slots as slot (slot.key)}
              {@render row(slot)}
            {/each}
          </div>
        {:else}
          <EmptyState
            size="sm"
            title={list === 'open' ? 'Nothing left to predict' : 'No matches have started yet'}
            text={teamFilter || hidePlaced
              ? 'Try showing all teams and matches you predicted.'
              : list === 'open'
                ? 'New free schedule matches show up here once teams create them.'
                : 'Matches move here when they start.'}
          />
        {/each}
      </div>

      <aside class="rp-aside" aria-label="Leaderboard">
        <div class="sheet-head"><span class="sheet-title">Leaderboard</span></div>
        <div class="rp-board-pick">
          <CustomSelect
            options={boardOptions}
            value={boardKey}
            compact={true}
            onSelect={(value) => (boardKey = value)}
          />
        </div>
        {#if board.length === 0}
          <EmptyState
            size="sm"
            title="No entries yet"
            text="The board fills in as people make predictions."
          />
        {:else}
          <div class="rp-board">
            {#each board as entry (entry.user.id)}
              <button
                type="button"
                class={[
                  'rp-entry',
                  { 'rp-me': entry.user.id === me?.id, 'rp-active': entry.user.id === viewing?.id },
                ]}
                aria-pressed={entry.user.id === shownId}
                onclick={() => view(entry.user)}
              >
                <span class="rp-rank">{entry.rank}</span>
                <span class="rp-entry-name">
                  {entry.user.name}{entry.user.id === me?.id ? ' (you)' : ''}
                </span>
                <span class="rp-entry-score">
                  {boardKey === 'total'
                    ? points(entry.points)
                    : `${entry.points < 0 ? '−' : '+'}${points(Math.abs(entry.points))}`}
                </span>
              </button>
            {/each}
          </div>
          <p class="rp-note">
            {boardKey === 'total'
              ? 'All points, with those on matches still to be played.'
              : 'Points won and lost on matches played that week.'}
          </p>
        {/if}
      </aside>
    </div>
  </div>
</div>

{#snippet cell(label: string, value: string, note = '')}
  <div class="rp-cell">
    <div class="rp-label">{label}</div>
    <div class="rp-value">
      {value}{#if note}<small>{note}</small>{/if}
    </div>
  </div>
{/snippet}

{#snippet row(slot: RollingSlot)}
  {const placed = $derived(shown.get(slot.key) ?? null)}
  {const pool = $derived(book.pools[slot.key] ?? EMPTY_POOL)}
  {const result = $derived(placed ? settle(slot, placed, pool).result : null)}
  {const countdown = $derived(lockCountdown(slot))}
  {const ownTeam = $derived([slot.teamAId, slot.teamBId].find((id) => ownTeams.has(id)))}
  {const editing = $derived(draft?.key === slot.key && slot.state === 'open' && canPredict)}
  <div class="rp-row">
    <div class="rp-when">
      {#if slot.matchId}
        <a href={resolve('/matches/[id]', { id: slot.matchId })}>
          {slot.scheduledAt ? formatMatchTime(slot.scheduledAt) : 'No time yet'}
        </a>
      {/if}
      {#if slot.kind === 'free'}<span>Free schedule</span>{/if}
      {#if countdown}<span class="rp-soon">{countdown}</span>{/if}
      {#if !slot.counts}
        <span>No predictions: added under {FREE_MATCH_NOTICE_HOURS}h before the start</span>
      {/if}
    </div>
    {#each [slot.teamAId, slot.teamBId] as teamId, index (teamId)}
      {const isPick = $derived(placed?.teamId === teamId)}
      {const against = $derived(Boolean(ownTeam) && ownTeam !== teamId)}
      <button
        type="button"
        class={[
          'rp-team',
          {
            'rp-a': index === 0,
            'rp-lost': slot.state === 'final' && slot.winnerId !== teamId,
            'rp-pick': isPick && result !== 'won' && result !== 'lost',
            'rp-hit': isPick && result === 'won',
            'rp-miss': isPick && result === 'lost',
            'rp-chosen': editing && draft?.teamId === teamId,
          },
        ]}
        aria-pressed={editing ? draft?.teamId === teamId : isPick}
        disabled={!canPredict || slot.state !== 'open' || !slot.counts || against}
        title={against && canPredict ? "You can't predict against your own team" : undefined}
        onclick={() => choose(slot, teamId)}
      >
        {#if teamById.get(teamId)?.logo_url}
          <img src={teamById.get(teamId)?.logo_url} alt="" class="rp-logo" />
        {/if}
        <span class="rp-name">{teamName(teamId)}</span>
        <span class="rp-tag">{teamTag(teamId)}</span>
        <span class="rp-odds">
          {#if slot.counts}{formatMultiplier(multiplier(pool, index === 0 ? 'a' : 'b'))}{/if}
          {#if isPick && placed}<small>{points(placed.points)} pts</small>{/if}
        </span>
      </button>
      {#if index === 0}
        <div class="rp-mid">
          {#if slot.state === 'final'}
            <b>Final</b>{resultNote(slot)}
          {:else if slot.state === 'void'}
            <b>Void</b>{resultNote(slot)}
          {:else if slot.state === 'locked'}
            <b>vs</b>Locked
          {:else}
            <b>vs</b>
          {/if}
        </div>
      {/if}
    {/each}
    {#if editing && draft}
      {@render stake(slot, draft)}
    {/if}
  </div>
{/snippet}

{#snippet stake(slot: RollingSlot, chosen: NonNullable<typeof draft>)}
  {const spendable = $derived(spendableOn(slot))}
  {const amount = $derived(chosen.points ?? 0)}
  {const valid = $derived(Number.isInteger(amount) && amount >= 1 && amount <= spendable)}
  <form
    class="rp-stake"
    onsubmit={(event) => {
      event.preventDefault()
      if (valid) save(slot, chosen.teamId, amount)
    }}
  >
    <label>
      Points on {teamName(chosen.teamId)}
      <input
        type="number"
        inputmode="numeric"
        min="1"
        max={spendable}
        step="1"
        required
        bind:value={chosen.points}
      />
    </label>
    <div class="rp-quick">
      {#each [50, 100, 250].filter((n) => n < spendable) as quick (quick)}
        <button type="button" onclick={() => (chosen.points = quick)}>{quick}</button>
      {/each}
      {#if spendable > 0}
        <button type="button" onclick={() => (chosen.points = spendable)}>
          All {points(spendable)}
        </button>
      {/if}
    </div>
    <p class="rp-pays" aria-live="polite">
      {#if amount > spendable}
        You have {points(spendable)} points to use.
      {:else if valid}
        Pays <b>{points(payout(slot, chosen.teamId, amount))}</b> at today's odds, which move until the
        match starts.
      {:else}
        Enter how many points to put on this team.
      {/if}
    </p>
    <div class="rp-actions">
      <button type="submit" class="rp-save" disabled={!valid || book.saving}>Save</button>
      {#if book.on(slot.key)}
        <button
          type="button"
          class="rp-link"
          disabled={book.saving}
          onclick={() => save(slot, null, 0)}
        >
          Take back
        </button>
      {/if}
      <button type="button" class="rp-link" onclick={() => (draft = null)}>Cancel</button>
    </div>
  </form>
{/snippet}

<style src="./Predictions.css"></style>
