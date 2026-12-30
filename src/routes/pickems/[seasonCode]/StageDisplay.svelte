<script lang="ts">
  import { onMount, untrack, type Snippet } from 'svelte'

  import { resolve } from '$app/paths'
  import StageBracket from '#lib/components/StageBracket.svelte'
  import { STAGE_LABELS, stageSlots, type StageBracketData } from '#lib/seasons/stage-brackets.ts'
  import type { PickemTeam } from '#lib/pickems.ts'
  import { rollingPickResult, type RollingSlot } from '#lib/rolling-pickems.ts'
  import type { RollingPicks } from './rolling-picks.svelte.ts'
  import type { PageData } from './$types'

  interface Props {
    stage: StageBracketData
    teams: Record<string, PickemTeam>
    season: PageData['season']
    heading: string
    /** The pick'em that takes these picks; without one the bracket is only shown. */
    rolling: PageData['rolling']
    picks: RollingPicks | null
    /** The menu of the season's pick'ems and stages, docked under the header. */
    tabs?: Snippet
  }

  let { stage, teams, season, heading, rolling, picks, tabs }: Props = $props()

  const slots = $derived(stageSlots(stage))
  const decided = $derived(slots.filter((s) => s.winnerId).length)

  // Ticks so a match locks on screen when it starts, without a reload.
  let now = $state(untrack(() => rolling?.now ?? 0))
  onMount(() => {
    now = Date.now()
    const timer = setInterval(() => (now = Date.now()), 15_000)
    return () => clearInterval(timer)
  })

  /** The pick'em's slot behind each of this stage's matches. */
  const rollingSlots = $derived.by(() => {
    const matchIds = new Set(slots.map((s) => s.matchId))
    return (rolling?.slots ?? []).filter((s) => s.kind === 'stage' && matchIds.has(s.matchId))
  })
  const isOpen = (s: RollingSlot) =>
    s.state === 'open' && (!s.startAt || Date.parse(s.startAt) > now)
  const openSlots = $derived(rollingSlots.filter(isOpen))
  const canPick = $derived(Boolean(rolling?.viewer.canEdit))

  const mine = $derived(picks?.mine ?? { picks: {}, pickedAt: {} })
  const picksByMatch = $derived(
    Object.fromEntries(
      rollingSlots.flatMap((s) => {
        const pick = mine.picks[s.key]
        return pick ? [[s.matchId!, pick]] : []
      })
    )
  )
  const lockedMatchIds = $derived(
    slots.flatMap((s) =>
      s.matchId && !openSlots.some((open) => open.matchId === s.matchId) ? [s.matchId] : []
    )
  )
  const unscored = $derived(
    Object.fromEntries(
      rollingSlots.flatMap((s) => {
        if (!mine.picks[s.key]) return []
        if (s.state === 'void') return [[s.matchId!, 'No points']]
        return rollingPickResult(s, mine) === 'late' ? [[s.matchId!, 'Picked late']] : []
      })
    )
  )

  const meta = $derived(
    [
      `${decided} of ${slots.length} series decided`,
      canPick && openSlots.length > 0
        ? `${openSlots.filter((s) => mine.picks[s.key]).length} of ${openSlots.length} open picked`
        : '',
    ]
      .filter(Boolean)
      .join(' · ')
  )

  const status = $derived.by(() => {
    if (!rolling) return "Picks aren't open yet"
    if (rolling.preview) return 'Preview only'
    if (rolling.event.status === 'scored') return 'Final'
    if (rolling.event.status !== 'open') return 'Picks locked'
    if (openSlots.length > 0) return 'Picks open'
    if (decided === slots.length) return 'All decided'
    return lockedMatchIds.length === slots.length ? 'Picks locked' : 'Picks open once teams are set'
  })
</script>

<!-- One Swiss, LCQ or Grudge Match bracket, in the same sheet as the playoff bracket. -->
<div class="page-content stage-wrap">
  <div class="sheet">
    <header class="head">
      <div class="min-w-0">
        <p class="eyebrow">{season.name}</p>
        <h1 class="title">{heading}</h1>
        <p class="meta">{meta}</p>
      </div>
      {#if rolling?.event.status === 'open' && !rolling.viewer.isLoggedIn}
        <a class="login" href={resolve('/auth/login')}>Log in to make picks</a>
      {:else}
        <span class="status">{status}</span>
      {/if}
    </header>

    {@render tabs?.()}

    <section class="sheet-section" aria-labelledby="stage-title">
      <div class="sheet-head">
        <h2 class="sheet-title" id="stage-title">{STAGE_LABELS[stage.key]}</h2>
        <span class="sheet-note">{stage.note}</span>
        {#if canPick}
          <span class={['message', { bad: picks?.message?.bad }]} role="status" aria-live="polite"
            >{picks?.saving ? 'Saving…' : (picks?.message?.text ?? '')}</span
          >
        {/if}
      </div>
      <div class="sheet-body">
        <!-- Keyed so each stage starts scrolled to its first round. -->
        {#key stage.key}
          <StageBracket
            {stage}
            {teams}
            {lockedMatchIds}
            {unscored}
            picks={picksByMatch}
            ownTeamIds={rolling?.myTeamIds}
            onPick={canPick
              ? (matchId, teamId) => {
                  const slot = openSlots.find((s) => s.matchId === matchId)
                  if (slot) picks?.choose(slot.key, teamId)
                }
              : undefined}
          />
        {/key}
      </div>
    </section>
  </div>
</div>

<style>
  /* The header of PickemDisplay.css, so switching displays doesn't move the page. */
  .stage-wrap {
    max-width: 75rem;
    margin: 0 auto;
    padding: 1.5rem 0 2.5rem;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-lg);
    padding: 1.5rem 1.5rem 1.125rem;
  }

  .eyebrow {
    margin: 0;
    font-size: var(--fs-label);
    line-height: 1.35;
    font-weight: 700;
    color: var(--accent-text);
  }

  .title {
    margin: 0.375rem 0 0;
    font-size: var(--fs-figure);
    line-height: 1.05;
    font-weight: 700;
    color: var(--text);
  }

  .meta {
    margin: 0.5rem 0 0;
    font-size: var(--fs-small);
    color: rgba(255, 255, 255, 0.66);
  }

  .login {
    display: inline-flex;
    align-items: center;
    min-height: 2.5rem;
    padding: 0 1rem;
    border-radius: var(--r-lg);
    background: var(--main);
    font-size: var(--fs-small);
    font-weight: 700;
    color: var(--main-ink);
  }

  .login:hover {
    background: var(--main-hover);
  }

  .message {
    margin-left: auto;
    font-size: var(--fs-label);
    color: var(--good);
  }

  .message.bad {
    color: var(--bad);
  }

  .status {
    font-size: var(--fs-small);
    color: rgba(255, 255, 255, 0.6);
  }

  @media (max-width: 900px) {
    .stage-wrap {
      padding-top: 1rem;
    }

    .head {
      padding: 1.125rem 0.875rem 0.875rem;
    }

    .title {
      font-size: var(--fs-heading);
    }
  }
</style>
