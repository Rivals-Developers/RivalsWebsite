<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'

  import { resolve } from '$app/paths'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { formatMatchTime } from '#lib/format/match-time.ts'
  import {
    FREE_MATCH_NOTICE_HOURS,
    rollingPickResult,
    scoreRolling,
    type RollingPayload,
    type RollingSlot,
  } from '#lib/rolling-pickems.ts'
  import type { PickemTeam } from '#lib/pickems.ts'
  import type { PageData } from './$types'

  interface Props {
    display: NonNullable<PageData['rolling']>
    season: PageData['season']
    heading: string
    me: PageData['me']
    /** The Playoffs | Regular season switch, when the season has both. */
    tabs?: Snippet
  }

  let { display: data, season, heading, me, tabs }: Props = $props()

  // Ticks so a match locks on screen when it starts, without a reload.
  let now = $state(untrack(() => data.now))
  onMount(() => {
    now = Date.now()
    const timer = setInterval(() => (now = Date.now()), 15_000)
    return () => clearInterval(timer)
  })

  const slots = $derived<RollingSlot[]>(
    data.slots.map((s) =>
      s.state === 'open' && s.startAt && Date.parse(s.startAt) <= now
        ? { ...s, state: 'locked' }
        : s
    )
  )
  const teamById = $derived(new Map((data.teams as PickemTeam[]).map((t) => [t.id, t])))
  const ownTeams = $derived(new Set(data.myTeamIds))

  // ---- Picks: each tap saves on its own ----

  let mine = $state.raw<RollingPayload>(untrack(() => data.myPicks))
  let saving = $state(0)
  let message = $state<{ text: string; bad: boolean } | null>(null)
  /** Saves go one after another, so the last tap is always the one that sticks. */
  let queue: Promise<void> = Promise.resolve()

  function withPick(payload: RollingPayload, key: string, teamId: string | null): RollingPayload {
    const picks = { ...payload.picks }
    const pickedAt = { ...payload.pickedAt }
    if (teamId) {
      picks[key] = teamId
      pickedAt[key] = new Date().toISOString()
    } else {
      delete picks[key]
      delete pickedAt[key]
    }
    return { picks, pickedAt }
  }

  function choose(slot: RollingSlot, teamId: string) {
    const before = mine.picks[slot.key] ?? null
    // Tapping your current pick again clears it.
    const next = before === teamId ? null : teamId
    mine = withPick(mine, slot.key, next)
    message = null
    saving += 1
    queue = queue.then(async () => {
      try {
        const response = await fetch(`/api/pickems/${season.id}/picks`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ slotKey: slot.key, teamId: next }),
        })
        const result = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(result.message || 'Your pick was not saved. Try again.')
        message = { text: 'Saved', bad: false }
      } catch (err) {
        // Put the old pick back, unless it was changed again since.
        if ((mine.picks[slot.key] ?? null) === next) mine = withPick(mine, slot.key, before)
        const text = err instanceof Error ? err.message : 'Your pick was not saved. Try again.'
        message = { text, bad: true }
      } finally {
        saving -= 1
      }
    })
  }

  // ---- Whose picks are on screen ----

  let viewing = $state<{ id: string; name: string } | null>(null)
  let theirs = $state.raw<RollingPayload | null>(null)
  let loadError = $state<string | null>(null)
  const payload = $derived<RollingPayload>(viewing ? (theirs ?? { picks: {}, pickedAt: {} }) : mine)
  const canPick = $derived(data.viewer.canEdit && !viewing)

  async function view(user: { id: string; name: string } | null) {
    viewing = user && user.id !== me?.id ? user : null
    theirs = null
    loadError = null
    message = null
    if (!viewing) return
    // Only started matches can be shown for someone else.
    list = 'played'
    const { id } = viewing
    try {
      const response = await fetch(`/api/pickems/${season.id}/picks/${id}`)
      if (!response.ok) throw new Error()
      const picks = (await response.json()) as RollingPayload
      if (viewing?.id === id) theirs = picks
    } catch {
      if (viewing?.id === id) loadError = 'Could not load these picks. Try again.'
    }
  }

  // ---- What is listed ----

  let list = $state<'open' | 'played'>(
    untrack(() => (data.slots.some((s) => s.state === 'open') ? 'open' : 'played'))
  )
  let teamFilter = $state('')
  let hidePicked = $state(false)

  const teamOptions = $derived([
    { value: '', label: 'All teams' },
    ...[...teamById.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ value: t.id, label: t.name })),
  ])

  const openSlots = $derived(slots.filter((s) => s.state === 'open'))
  const pickedOpen = $derived(openSlots.filter((s) => mine.picks[s.key]).length)

  type Section = { key: string; title: string; note?: string; slots: RollingSlot[] }

  const startMs = (s: RollingSlot) => (s.startAt ? Date.parse(s.startAt) : 0)

  const sections = $derived.by<Section[]>(() => {
    const shown = slots.filter(
      (s) =>
        (!teamFilter || s.teamAId === teamFilter || s.teamBId === teamFilter) &&
        (list === 'played' || !hidePicked || !mine.picks[s.key])
    )
    const of = (key: string, title: string, within: RollingSlot[], note?: string): Section => ({
      key,
      title,
      note,
      slots: within,
    })
    if (list === 'open') {
      const open = shown.filter((s) => s.state === 'open')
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
    const done = shown.filter((s) => s.state !== 'open').sort((a, b) => startMs(b) - startMs(a))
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
        'No result to score',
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
  const shownScore = $derived(
    viewing
      ? { score: shownRow?.score ?? 0, decided: shownRow?.decided ?? 0 }
      : scoreRolling(slots, mine)
  )

  const isFinal = $derived(data.event.status === 'scored')
  const statusText = $derived(
    data.preview
      ? 'Preview only'
      : isFinal
        ? 'Final'
        : data.event.status === 'open'
          ? 'Picks open'
          : 'Picks locked'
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

  function resultNote(slot: RollingSlot): string {
    switch (rollingPickResult(slot, payload)) {
      case 'none':
        return 'No pick'
      case 'late':
        return 'Picked late'
      case 'uncounted':
        return 'No points'
      default:
        return ''
    }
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
            ? "Draft preview: only admins can see this page until the pick'em is opened."
            : 'Pick any match now. Each one locks when it starts.'}
        </p>
      </div>
      {#if !data.viewer.isLoggedIn && data.event.status === 'open'}
        <a class="rp-login" href={resolve('/auth/login')}>Log in to make picks</a>
      {:else}
        <span class="rp-status">{statusText}</span>
      {/if}
    </header>

    {@render tabs?.()}

    <div class="rp-strip">
      <div class="rp-cell">
        <div class="rp-label">{viewing ? `${viewing.name}'s points` : 'Points'}</div>
        <div class="rp-value">{shownId ? shownScore.score : '—'}</div>
      </div>
      <div class="rp-cell">
        <div class="rp-label">Rank</div>
        <div class="rp-value">
          {#if shownRow}{shownRow.rank}<small>of {data.boards.total.length}</small>{:else}—{/if}
        </div>
      </div>
      <div class="rp-cell">
        <div class="rp-label">Accuracy</div>
        <div class="rp-value">
          {#if shownScore.decided > 0}{Math.round(
              (shownScore.score / shownScore.decided) * 100
            )}%<small>{shownScore.score} of {shownScore.decided}</small>{:else}—{/if}
        </div>
      </div>
      <div class="rp-cell">
        {#if viewing || !data.viewer.isLoggedIn}
          <div class="rp-label">Still open</div>
          <div class="rp-value">
            {openSlots.length}<small>{openSlots.length === 1 ? 'match' : 'matches'}</small>
          </div>
        {:else}
          <div class="rp-label">Open matches picked</div>
          <div class="rp-value">{pickedOpen}<small>of {openSlots.length}</small></div>
        {/if}
      </div>
    </div>

    <div class="rp-body">
      <div class="rp-main">
        {#if viewing}
          <div class="rp-viewing">
            <span>
              Viewing {viewing.name}'s picks. Matches that haven't started stay hidden.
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
                onclick={() => (list = 'open')}>To pick</button
              >
              <button
                type="button"
                class={{ 'rp-seg-on': list === 'played' }}
                aria-pressed={list === 'played'}
                onclick={() => (list = 'played')}>Started</button
              >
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
          {#if list === 'open' && canPick}
            <label class="rp-check">
              <input type="checkbox" bind:checked={hidePicked} /> Hide picked
            </label>
          {/if}
          <span class={['rp-message', { 'rp-bad': message?.bad }]} role="status" aria-live="polite"
            >{saving > 0 ? 'Saving…' : (message?.text ?? '')}</span
          >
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
            title={list === 'open' ? 'Nothing left to pick' : 'No matches have started yet'}
            text={teamFilter || hidePicked
              ? 'Try showing all teams and picked matches.'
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
            text="The board fills in as people make their picks."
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
                <span class="rp-entry-name"
                  >{entry.user.name}{entry.user.id === me?.id ? ' (you)' : ''}</span
                >
                <span class="rp-entry-score">{entry.score}<small>/{entry.decided}</small></span>
              </button>
            {/each}
          </div>
          <p class="rp-note">Correct picks out of those decided. Ties go to the better accuracy.</p>
        {/if}
      </aside>
    </div>
  </div>
</div>

{#snippet row(slot: RollingSlot)}
  {const pick = $derived(payload.picks[slot.key] ?? null)}
  {const result = $derived(rollingPickResult(slot, payload))}
  {const countdown = $derived(lockCountdown(slot))}
  {const ownTeam = $derived([slot.teamAId, slot.teamBId].find((id) => ownTeams.has(id)))}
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
        <span>For fun: added under {FREE_MATCH_NOTICE_HOURS}h before the start</span>
      {/if}
    </div>
    {#each [slot.teamAId, slot.teamBId] as teamId, index (teamId)}
      {const isPick = $derived(pick === teamId)}
      {const against = $derived(Boolean(ownTeam) && ownTeam !== teamId)}
      <button
        type="button"
        class={[
          'rp-team',
          {
            'rp-a': index === 0,
            'rp-lost': slot.state === 'final' && slot.winnerId !== teamId,
            'rp-pick': isPick && result !== 'correct' && result !== 'wrong',
            'rp-hit': isPick && result === 'correct',
            'rp-miss': isPick && result === 'wrong',
          },
        ]}
        aria-pressed={isPick}
        disabled={!canPick || slot.state !== 'open' || against}
        title={against && canPick ? "You can't pick against your own team" : undefined}
        onclick={() => choose(slot, teamId)}
      >
        {#if isPick}
          <span class="rp-mark" aria-hidden="true"
            >{result === 'correct' ? '✓' : result === 'wrong' ? '✕' : '●'}</span
          >
        {/if}
        {#if teamById.get(teamId)?.logo_url}
          <img src={teamById.get(teamId)?.logo_url} alt="" class="rp-logo" />
        {/if}
        <span class="rp-name">{teamName(teamId)}</span>
        <span class="rp-tag">{teamTag(teamId)}</span>
      </button>
      {#if index === 0}
        <div class="rp-mid">
          {#if slot.state === 'final'}
            <b>Final</b>{resultNote(slot)}
          {:else if slot.state === 'void'}
            <b>Void</b>
          {:else if slot.state === 'locked'}
            <b>vs</b>Locked
          {:else}
            <b>vs</b>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
{/snippet}

<style src="./RollingPickems.css"></style>
