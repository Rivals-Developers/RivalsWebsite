<!--
  The live map veto on /matches/[id] (docs/map-veto-design.md). The server
  enforces every step (/api/matches/[id]/veto); this panel draws the state and
  refetches it whenever Realtime reports a step.
-->
<script lang="ts">
  import '#lib/styles/admin.css'
  import { tick } from 'svelte'
  import { refreshAll } from '$app/navigation'
  import { VETO_CONFLICT, vetoView, type VetoSnapshot, type VetoState } from '#lib/matches/veto.ts'
  import type { VetoPrepCommand } from '#lib/matches/vetoCommand.ts'
  import CustomSelect from './CustomSelect.svelte'
  import VetoTimeline from './VetoTimeline.svelte'
  import VetoReadyCheck from './VetoReadyCheck.svelte'
  import VetoLockedLineup from './VetoLockedLineup.svelte'
  import VetoChoiceControls, {
    type VetoPending,
    type VetoVersion,
  } from './VetoChoiceControls.svelte'
  import { createVetoSession } from './vetoSession.svelte'
  import VetoTurnRail from './VetoTurnRail.svelte'
  import VetoAdminControls from './VetoAdminControls.svelte'
  import VetoScoutingBoard from './VetoScoutingBoard.svelte'
  import {
    undoStepLabel,
    vetoActionSentence,
    vetoTimelineSteps,
    type VetoTeam,
    type VetoTransport,
  } from './vetoPresentation'

  let {
    transport,
    variant = 'match',
    teams,
    initial,
    teamId = null,
    captainTeamId = null,
    rosters = {},
    isAdmin = false,
    art = {},
    plans = {},
    scenes = {},
    showLockedLineup = false,
  }: {
    transport: VetoTransport
    /** The demo drops the sheet header and uses the bigger turn rail. */
    variant?: 'match' | 'demo'
    /** Both teams, in match order (team A first, as in the match stats). */
    teams: VetoTeam[]
    initial: VetoState | null
    /** The team the viewer captains (or stands in for) in this match, if any. */
    teamId?: string | null
    /** The team the viewer is the real captain of: they can name its stand-in. */
    captainTeamId?: string | null
    /** Team id -> active players, for the stand-in picker. */
    rosters?: Record<string, { id: string; name: string }[]>
    isAdmin?: boolean
    plans?: Record<string, string>
    scenes?: Record<string, string>
    art?: Record<string, string | null>
    showLockedLineup?: boolean
  } = $props()

  const session = createVetoSession(
    () => initial,
    () => transport,
    onSessionChange
  )
  const currentState = $derived(session.state)
  const snap = $derived(currentState?.veto ?? null)
  const busy = $derived(session.busy)
  let pending = $state<VetoPending | null>(null)
  /** Our own confirm is in flight: its reply isn't a change someone else made */
  let confirming = false
  let keyboardConfirm = false
  let revealTurnCrest = $state(false)
  let revealedMaps = $state.raw(new Set<string>())
  let previousViewer: string | null | undefined
  let liveText = $state('')
  let turnEl = $state<HTMLHeadingElement>()
  let choiceControls = $state<ReturnType<typeof VetoChoiceControls>>()
  let mapButtons = $state<Record<string, HTMLButtonElement | undefined>>({})
  /** The map a click on the strip is showing in the dossier, if it isn't the turn's map. */
  let inspected = $state.raw<{ map: string; snapshot: VetoSnapshot | null } | null>(null)

  const demo = $derived(variant === 'demo')
  const v = $derived(snap ? vetoView(snap) : null)
  const teamIdx = (id: string | null) => teams.findIndex((t) => t.id === id)
  const team = (id: string | null) => teams[teamIdx(id)]
  const nameOf = (id: string | null) => team(id)?.name ?? null
  const hasMatchup = $derived(
    teams.length === 2 && (!snap?.run || (!!team(snap.run.teamAId) && !!team(snap.run.teamBId)))
  )
  const currentTeam = $derived(nameOf(v?.current?.teamId ?? null))
  // busy is not part of this: flipping it dropped the hint and dimmed the board on every step
  const canAct = $derived(!!v?.current?.teamId && (isAdmin || teamId === v.current.teamId))
  const ownTurn = $derived(!!v?.current && teamId === v.current.teamId)
  const turnLabel = $derived(
    ownTurn ? 'Your turn' : isAdmin ? `Acting for ${currentTeam}` : `Waiting for ${currentTeam}`
  )
  // Who the viewer is, shown on every view so a captain can tell the board is theirs
  const viewerIdx = $derived(isAdmin ? -1 : teamIdx(teamId))
  const viewerChip = $derived(
    isAdmin
      ? 'Admin: can act for either team'
      : viewerIdx >= 0
        ? `${captainTeamId === teamId ? 'Captain' : 'Stand-in'} for ${teams[viewerIdx].name}`
        : 'Spectating'
  )

  const steps = $derived(v ? vetoTimelineSteps(v, teams, showLockedLineup) : [])
  const now = $derived(v?.current ? steps[v.current.order] : null)

  const sideMap = $derived(v?.current?.kind === 'side' ? (v.actions.at(-1)?.map ?? null) : null)
  const focusMap = $derived(
    sideMap ??
      (inspected?.snapshot === snap ? inspected.map : v?.remaining[0]) ??
      snap?.pool[0] ??
      ''
  )
  const disposition = $derived(
    v?.actions.find((action) => action.kind !== 'side' && action.map === focusMap)
  )
  function inspect(map: string) {
    if (busy || (focusMap === map && inspected?.snapshot === snap)) return
    clearChoice()
    inspected = { map, snapshot: snap }
  }
  const lastManualStep = $derived(v?.actions.findLast((action) => !action.auto))
  const undoLabel = $derived(
    showLockedLineup && lastManualStep ? undoStepLabel(lastManualStep, nameOf) : 'Undo last step'
  )
  function turnAnnouncement() {
    if (v?.done) return 'Maps locked.'
    if (!now?.name) return ''
    return `${ownTurn ? `${now.name}, your turn` : turnLabel}. ${now.action}.`
  }

  function onSessionChange(previous: VetoState | null, next: VetoState, fromPage: boolean) {
    const before = previous?.veto?.run
    const previousView = previous?.veto ? vetoView(previous.veto) : null
    const previousTeamId = previousView?.current?.teamId
    const previousStandIns = previous?.veto?.prep.standIns
    const nextStandIns = next.veto?.prep.standIns
    const standInsChanged = teams.some(({ id }) => previousStandIns?.[id] !== nextStandIns?.[id])
    const abandonedConfirm = pending ? choiceControls?.confirmButton() : undefined
    if (pending) {
      pending = null
      if (!confirming) session.problem = VETO_CONFLICT
    }

    const after = next.veto?.run
    const prior = before?.actions ?? []
    const actions = after?.actions ?? []
    const extendsRun =
      before?.runId === after?.runId &&
      prior.every((a, i) => actions[i]?.map === a.map && actions[i]?.side === a.side)
    const added = actions.slice(prior.length)
    const currentTeamId = v?.current?.teamId
    revealTurnCrest =
      extendsRun &&
      added.length > 0 &&
      !keyboardConfirm &&
      !!previousTeamId &&
      !!currentTeamId &&
      previousTeamId !== currentTeamId
    revealedMaps = new Set(
      extendsRun && !keyboardConfirm
        ? added
            .filter((action) => action.kind === 'pick' || action.kind === 'ban')
            .map((action) => action.map)
        : []
    )
    if (!extendsRun) liveText = `The veto changed. ${turnAnnouncement()}`
    else if (added.length) {
      liveText = [...added.map((a) => vetoActionSentence(a, nameOf)), turnAnnouncement()].join(' ')
    }

    if (
      !fromPage &&
      transport.channel &&
      (!extendsRun || !added.length || previousView?.done !== v?.done || standInsChanged)
    ) {
      void refreshAll()
    }
    if (abandonedConfirm) void handOffFocus(abandonedConfirm)
  }

  $effect(() => {
    const viewer = isAdmin ? 'admin' : teamId
    if (viewer === previousViewer) return
    previousViewer = viewer
    pending = null
  })

  function currentVersion(): VetoVersion | null {
    return currentState && snap?.run
      ? { revision: currentState.revision, runId: snap.run.runId }
      : null
  }

  function clearChoice() {
    session.problem = null
    pending = null
  }

  async function confirm(
    command: VetoPending,
    origin: HTMLButtonElement | undefined,
    keyboard: boolean
  ) {
    confirming = true
    keyboardConfirm = keyboard
    try {
      const saved = await session.send({ op: 'act', ...command })
      if (!saved && pending) return
    } finally {
      confirming = false
      keyboardConfirm = false
    }
    pending = null
    await handOffFocus(origin)
  }

  async function handOffFocus(origin: HTMLButtonElement | undefined) {
    await tick()
    if (!origin) return
    const focused = document.activeElement
    if (
      origin.isConnected
        ? origin !== choiceControls?.mapActionButton() || focused !== origin
        : focused !== document.body
    )
      return
    const next =
      canAct && (sideMap ? choiceControls?.firstSideButton() : v && mapButtons[v.remaining[0]])
    if (next) next.focus()
    else turnEl?.focus()
  }
  async function correct(op: 'undo' | 'reset') {
    const version = currentVersion()
    // busy blocks a repeat click without greying the buttons, which flashed on every step
    if (!version || busy) return
    pending = null
    if (await session.send({ op, ...version })) {
      liveText = `${op === 'undo' ? 'Undid a step.' : 'Veto reset.'} ${turnAnnouncement()}`
    }
  }

  // Ready check: both teams ready up, then the server flips the coin and opens the veto.
  const readyCheck = $derived(!!snap && !snap.run && !snap.notice)
  const coinWinner = $derived(readyCheck ? team(snap?.prep.coinWinnerId ?? null) : undefined)
  async function prepCommand(body: VetoPrepCommand) {
    if (!currentState || busy) return
    if (await session.send({ revision: currentState.revision, ...body })) {
      liveText =
        body.op === 'standin'
          ? 'Stand-in updated.'
          : snap?.run
            ? `Veto started. ${turnAnnouncement()}`
            : snap?.prep.coinWinnerId
              ? `Coin flipped. ${nameOf(snap.prep.coinWinnerId)} chooses who acts first.`
              : 'Ready check updated.'
    }
  }

  const flippedAt = $derived(
    snap?.run
      ? new Date(snap.run.flippedAt).toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })
      : null
  )
</script>

{#snippet teamKey()}
  <ul class="vp-key" aria-label="Team colours">
    {#each teams as t, i (t.id)}
      <li style:--team="var(--vp-t{i})">
        <span class="vp-swatch" aria-hidden="true"></span>
        {#if t.logo}<img class="crest" src={t.logo} alt="" />{/if}
        <span class="vp-key-name">{t.name}</span>
      </li>
    {/each}
  </ul>
{/snippet}

{#if snap && v && hasMatchup}
  <section
    id={demo ? undefined : 'veto'}
    class="sheet-section vp vp-scout"
    aria-labelledby={demo ? undefined : 'vp-title'}
    aria-label={demo ? 'Map veto' : undefined}
  >
    {#if !demo}
      <header class="sheet-head vp-head">
        <h2 id="vp-title" class="sheet-title">Map veto</h2>
        <span class="sheet-note">Best of {snap.bestOf} · {snap.pool.length} maps</span>
        <p
          class={['vp-you', { 'vp-you-team': viewerIdx >= 0 }]}
          style:--team={viewerIdx >= 0 ? `var(--vp-t${viewerIdx})` : undefined}
        >
          {viewerChip}
        </p>
      </header>
    {/if}
    <div class="sheet-body">
      {#if !demo}{@render teamKey()}{/if}

      <p class="vp-sr" aria-live="polite" aria-atomic="true">{liveText}</p>

      {#if v.open && v.bans.A !== v.bans.B}
        <p class="vp-meta vp-flip">
          {nameOf(snap.run?.teamAId ?? null)} gets {v.bans.A}
          {v.bans.A === 1 ? 'ban' : 'bans'}.
          {nameOf(snap.run?.teamBId ?? null)} gets {v.bans.B}
          {v.bans.B === 1 ? 'ban' : 'bans'}.
        </p>
      {/if}

      {#if session.problem && !pending}
        <p class="vp-flash" role="status">{session.problem}</p>
      {/if}
      {#if !v.open || v.done}
        <div class={['vp-turn', { 'vp-turn-complete': v.done }]}>
          {#if v.done}
            <h3
              aria-level={demo ? 2 : undefined}
              class="vp-focus-heading vp-turn-text"
              bind:this={turnEl}
              tabindex="-1"
            >
              Maps locked
            </h3>
          {:else if coinWinner}
            <p class="vp-turn-text">
              {coinWinner.name} won the coin flip and chooses who acts first.
            </p>
          {:else if readyCheck}
            <p class="vp-turn-text">
              Ready check: the coin flip runs once both captains are ready.
            </p>
          {:else}
            <p class="vp-turn-text">{snap.notice ?? 'The veto opens once the match is ready.'}</p>
          {/if}
        </div>
        {#if demo}
          <p class="vp-now-meta">Best of {snap.bestOf}</p>
          {@render teamKey()}
        {/if}
        {#if readyCheck}
          <VetoReadyCheck {teams} {teamId} {isAdmin} {busy} prep={snap.prep} {prepCommand} />
        {/if}
        {#if showLockedLineup && v.done}
          <VetoLockedLineup actions={v.actions} {art} {nameOf} />
        {/if}
      {:else if now && v.current}
        {#if demo}
          <VetoTurnRail
            {now}
            opponent={teams[1 - now.teamIndex]}
            {steps}
            order={v.current.order}
            bestOf={snap.bestOf}
            owner={ownTurn ? `Your turn · ${now.name}` : turnLabel}
            revealCrest={revealTurnCrest}
            bind:heading={turnEl}
          />
        {:else}
          <div class="vp-now" style:--team="var(--vp-t{now.teamIndex})">
            <h3
              class="vp-focus-heading vp-turn-text"
              bind:this={turnEl}
              tabindex="-1"
              aria-describedby="vp-turn-meta"
            >
              <span class={['vp-now-team', { 'vp-now-dot': sideMap }]}>
                {#if now.logo}
                  {#key now.teamIndex}
                    <img
                      class={['vp-now-crest', { 'vp-now-crest-reveal': revealTurnCrest }]}
                      src={now.logo}
                      alt=""
                    />
                  {/key}
                {/if}
                <span class="vp-now-who">{turnLabel}</span>
              </span>
              <!-- The board's own heading already says "Ban a map" or "Pick a map". -->
              <span class={{ 'vp-sr': !sideMap }}>{now.action}</span>
            </h3>
            <p class="vp-now-meta" id="vp-turn-meta">
              Step {v.current.order + 1} of
              {steps.length}
            </p>
          </div>
        {/if}
      {/if}

      {#if v.open}
        <VetoScoutingBoard
          {plans}
          {scenes}
          {snap}
          {v}
          {teams}
          {art}
          {busy}
          {revealedMaps}
          {sideMap}
          {focusMap}
          focusChosen={inspected?.snapshot === snap}
          {inspect}
          bind:mapButtons
        />
        <VetoChoiceControls
          {v}
          {busy}
          {isAdmin}
          {canAct}
          {sideMap}
          teamIndex={teamIdx(v.current?.teamId ?? null)}
          {disposition}
          {focusMap}
          focusChosen={inspected?.snapshot === snap}
          version={currentVersion()}
          bind:pending
          bind:this={choiceControls}
          problem={session.problem}
          {clearChoice}
          onConfirm={confirm}
        />
      {/if}
      {#if v.open && (!v.done || showLockedLineup)}
        <VetoTimeline {steps} currentOrder={v.current?.order ?? -1} />
      {/if}
      {#if v.open}
        <p class="vp-meta vp-coin">
          {nameOf(snap.prep.coinWinnerId ?? snap.run?.teamAId ?? null)} won the coin flip, {flippedAt}
        </p>
      {/if}

      {#if snap.run && isAdmin}
        <VetoAdminControls
          label={demo ? null : 'Admin controls'}
          {undoLabel}
          canUndo={!!lastManualStep}
          resetLabels={demo
            ? ['Restart demo', 'Confirm restart']
            : ['Reset veto to the ready check', 'Restart veto']}
          {busy}
          revision={currentState?.revision ?? 0}
          {correct}
        />
      {/if}

      {#if !v.done}
        {#each teams.filter((t) => rosters[t.id] && (isAdmin || captainTeamId === t.id)) as t (t.id)}
          <div class="vp-meta vp-standin">
            <span>Stand-in captain for {t.name} this match</span>
            <div class="vp-standin-select">
              <!-- Read-only binding: the server's answer sets the value, so a refused change reverts.
                   Searchable, because only the search box picks with the arrow keys and Enter. -->
              <CustomSelect
                compact
                searchable
                label="Stand-in captain for {t.name} this match"
                disabled={busy}
                options={[
                  { value: '', label: 'None' },
                  ...(rosters[t.id] ?? []).map((player) => ({
                    value: player.id,
                    label: player.name,
                  })),
                ]}
                bind:value={() => snap.prep.standIns[t.id] ?? '', () => {}}
                onSelect={(profileId) =>
                  prepCommand({ op: 'standin', teamId: t.id, profileId: profileId || null })}
              />
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </section>
{/if}

<style>
  @import './vetoControls.css';
  /* Veto tokens: every colour the three veto components use; site tokens come from layout.css */
  .vp {
    --vp-t-1: var(--text-muted);
    --vp-t0: var(--info); /* team A blue, as in the match stats */
    --vp-t1: var(--bad-text); /* team B red */
    --vp-line: var(--admin-line);
    --vp-line-strong: var(--admin-line-strong);
    --vp-raised: var(--admin-surface-raised);
    --vp-ink: var(--heading);
    --vp-scrim: color-mix(in srgb, var(--background) 94%, transparent);
    --vp-scrim-mid: color-mix(in srgb, var(--background) 60%, transparent);
    /* Tile radius of the compare page's map tiles and the site's buttons */
    --vp-radius: var(--r-lg);
    container-type: inline-size;
  }

  .vp-you {
    margin-inline-start: auto;
    font-size: var(--fs-label);
    font-weight: 600;
    color: var(--text-muted);
  }
  .vp-you-team {
    color: var(--team);
  }
  /* Legend in the compare page's style: a small square, then the plain team name */
  .vp-key {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2xs) var(--sp-lg);
    margin: 0 0 0.875rem;
    padding: 0;
    list-style: none;
    font-size: var(--fs-small);
    color: var(--text);
  }
  .vp-key li {
    display: flex;
    align-items: center;
    gap: var(--sp-xs);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .vp-swatch {
    flex: none;
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 2px;
    background: var(--team);
  }
  .vp-key .crest {
    width: 1.125rem;
    height: 1.125rem;
  }
  .vp-standin {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-sm);
    margin-top: 0.75rem;
  }
  .vp-standin-select {
    flex: 0 1 14rem;
    min-width: 0;
  }
  @media (pointer: coarse) {
    .vp-standin-select :global(.select-trigger) {
      min-height: 2.75rem; /* 44px touch target */
    }
  }
  .vp-flip {
    margin: 0 0 0.875rem;
  }
  .vp-coin {
    margin-top: 0.25rem;
  }
  .vp-now {
    margin-bottom: 0.875rem;
  }
  .vp-now-meta {
    margin-top: 0.125rem;
    color: var(--text-muted);
    font-size: var(--fs-small);
    font-variant-numeric: tabular-nums;
  }
  .vp-now .vp-turn-text {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-3xs) var(--sp-sm);
    font-size: var(--fs-title);
  }
  .vp-now-team {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-sm);
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  /* the one line a captain must read first, so the team colour sits on the name itself */
  .vp-now-who {
    color: var(--team);
  }
  .vp-now-dot::after {
    content: '·';
    margin-inline-start: 0.125rem;
    color: var(--text-muted);
  }
  .vp-now-crest {
    flex: none;
    inline-size: 1.375rem;
    block-size: 1.375rem;
    object-fit: contain;
  }
  @container (max-width: 32rem) {
    .vp-now .vp-turn-text {
      font-size: var(--fs-title);
    }
  }
  .vp-focus-heading {
    font-weight: 700;
  }
  .vp-turn {
    margin-bottom: 0.875rem;
  }
  .vp-turn-text {
    font-size: var(--fs-title);
    color: var(--vp-ink);
    line-height: 1.25;
    overflow-wrap: anywhere;
  }
  .vp-flash {
    margin: 0 0 0.75rem;
    font-size: var(--fs-small);
    color: var(--bad-text);
  }

  /* The tray pins to the bottom-right corner the fixed help button lives in. */
  :global(body:has(.vp-actions) .bug-fab:not(.bug-fab-inline)) {
    display: none;
  }
  :global(.vp:has(.vp-actions) .vp-order summary),
  :global(.vp:has(.vp-actions) .vp-admin button) {
    scroll-margin-block: 4rem 8rem;
  }
  .vp-focus-heading:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
</style>
