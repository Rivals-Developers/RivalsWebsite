<!-- The team as a lineup. Picking a player shows how a sub would do in their place. -->
<script lang="ts">
  import type { Snippet } from 'svelte'
  import { ChevronLeft, ChevronRight } from '@lucide/svelte'
  import { rankIconUrlByKey } from '#lib/icons.ts'
  import { rankImageKey, rankLabel } from '#lib/ranks/ranks.ts'
  import { type AvailableSub } from '#lib/subs.ts'
  import type { Fit, Lineup, PlayerFacts, RosterPlayer } from '#lib/subs-fit.ts'
  import { MIN_TEAM_PLAYERS } from '#lib/team-balance.ts'
  import AgentArt from './AgentArt.svelte'

  let {
    roster,
    lineup,
    sub,
    fit,
    canStep,
    rated,
    outId = $bindable(),
    playingIds = $bindable(),
    onpick,
    onstep,
    tools,
  }: {
    roster: RosterPlayer[]
    lineup: Lineup
    /** The sub being looked at; null when the filters leave nobody. */
    sub: AvailableSub | null
    fit: Fit | null
    canStep: boolean
    /** Ratings are released, so a player without one is worth pointing out. */
    rated: boolean
    outId: string
    playingIds: string[]
    onpick: () => void
    onstep: (by: 1 | -1) => void
    /** Shown beside the prompt. */
    tools?: Snippet
  } = $props()

  const OTHERS = MIN_TEAM_PLAYERS - 1
  const short = $derived(lineup.status === 'short')
  const out = $derived(short ? undefined : roster.find((p) => p.id === outId))
  const rest = $derived(roster.filter((p) => p.id !== outId))
  /** Past five on the roster, the captain also says which four play with the sub. */
  const mustPick = $derived(!!out && rest.length > OTHERS)
  const onStage = $derived(
    mustPick ? roster.filter((p) => p.id === outId || playingIds.includes(p.id)) : roster
  )
  const openSpots = $derived(mustPick ? OTHERS - playingIds.length : 0)

  function coverFor(player: RosterPlayer) {
    // Someone who was playing swaps places with the player who was out.
    playingIds = out
      ? playingIds.map((id) => (id === player.id ? out.id : id))
      : playingIds.filter((id) => id !== player.id)
    outId = player.id
    onpick()
  }
  let start: Touch | undefined
  function swipe(event: TouchEvent) {
    const end = event.changedTouches[0]
    if (!start || !end || !canStep) return
    const dx = end.clientX - start.clientX
    if (Math.abs(dx) > 48 && Math.abs(dx) > 2 * Math.abs(end.clientY - start.clientY))
      onstep(dx < 0 ? 1 : -1)
    start = undefined
  }
</script>

<div class="lineup">
  <div class="stage-head">
    <p class={['prompt', { big: !out && !short }]}>
      {#if short}
        <span class="warn">
          Your roster has fewer than {MIN_TEAM_PLAYERS} players, so the fit can’t be checked. Tell an
          admin.
        </span>
      {:else if out}
        Covering for <strong>{out.name}</strong>
        <button
          type="button"
          class="change"
          onclick={() => {
            outId = ''
            onpick()
          }}>Change</button
        >
        <span class="swap-hint">Pick another teammate to compare with them.</span>
      {:else}
        Who should your sub cover for? Pick a player to compare.
      {/if}
    </p>
    {@render tools?.()}
  </div>

  <ul class={['five', { choosing: !out }]} aria-label="Your lineup">
    {#each onStage as p (p.id)}
      {#if out && p.id === out.id}
        {@render slot()}
      {:else}
        <li class="spot">
          <AgentArt agent={p.mainAgent} size="tile" />
          {#if !short}
            <button type="button" class="hit" onclick={() => coverFor(p)}>
              <span class="sr-only">Cover for {p.name}</span>
            </button>
            <span class="swap" aria-hidden="true">Cover for</span>
          {/if}
          <div class="cap">
            <span class="cap-name">{p.name}</span>
            {#if rated}<span>{p.rating?.toFixed(2) ?? 'No rating'}</span>{/if}
            {@render rank(p)}
          </div>
        </li>
      {/if}
    {/each}
    {#each { length: openSpots }, n (n)}
      <li class="spot open">
        <AgentArt agent={null} size="tile" />
        <div class="cap"><span>Pick who plays</span></div>
      </li>
    {/each}
    {#if short}{@render slot()}{/if}
  </ul>

  {#if mustPick}
    <fieldset class="playing">
      <legend>Who plays with them ({playingIds.length} of {OTHERS})</legend>
      <div class="toggles">
        {#each rest as p (p.id)}
          <label class="toggle">
            <input
              type="checkbox"
              value={p.id}
              bind:group={playingIds}
              onchange={onpick}
              disabled={playingIds.length >= OTHERS && !playingIds.includes(p.id)}
            />
            {p.name}
          </label>
        {/each}
      </div>
    </fieldset>
  {/if}
</div>

{#snippet slot()}
  <li
    class="spot slot {fit?.kind ?? ''}"
    ontouchstart={(e) => (start = e.touches.length === 1 ? e.touches[0] : undefined)}
    ontouchend={swipe}
  >
    {#if out}<div class="departing" aria-hidden="true">
        <AgentArt agent={out.mainAgent} size="tile" />
      </div>{/if}
    {#if sub || !out}{#key sub?.profileId}<AgentArt
          agent={sub?.mainAgent ?? null}
          size="lead"
        />{/key}{/if}
    {#if canStep}
      <button type="button" class="step prev" aria-label="Previous sub" onclick={() => onstep(-1)}>
        <ChevronLeft size={24} />
      </button>
      <button type="button" class="step next" aria-label="Next sub" onclick={() => onstep(1)}>
        <ChevronRight size={24} />
      </button>
    {/if}
    <div class="cap">
      {#if out}
        <span>In for {out.name}{out.rating === null ? '' : ` (${out.rating.toFixed(2)})`}</span>
      {/if}
      <span class="cap-name"
        >{sub?.name ?? (lineup.status === 'pick-playing' ? 'Open spot' : 'Nobody yet')}</span
      >
      {#if sub}{@render rank(sub)}{/if}
    </div>
  </li>
{/snippet}

{#snippet rank(player: PlayerFacts)}
  {const icon = $derived(rankIconUrlByKey(rankImageKey(player.rank)))}
  {#if player.rank}
    <span class="cap-rank">
      {#if icon}<img src={icon} alt="" width="22" height="22" />{/if}
      {rankLabel(player.rank)}
    </span>
  {/if}
{/snippet}
