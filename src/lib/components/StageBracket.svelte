<script lang="ts">
  import { scrollFade } from '#lib/attachments/scroll-fade.ts'
  import type { StageBracketData, StageOutcome, StageSlot } from '#lib/seasons/stage-brackets.ts'

  type BracketTeam = { id: string; name: string; tag: string | null; logo_url?: string | null }

  interface Props {
    stage: StageBracketData
    teams: Record<string, BracketTeam>
    /** A search query: teams that don't match it fade so the matches stand out. */
    query?: string
    /** The viewer's team, named in the accent colour. */
    myTeamId?: string | null
    /** Picked team per real match id. Given without `onPick`, the picks are only shown. */
    picks?: Record<string, string>
    /** Points for a correct pick per match id, shown on the match. */
    points?: Record<string, number>
    /** Matches that no longer take picks. Decided and live ones never do. */
    lockedMatchIds?: string[]
    /**
     * Makes undecided matches pickable. Called with the new pick, or null when the current one is
     * tapped again. The caller owns `picks` and the saving.
     */
    onPick?: (matchId: string, teamId: string | null) => void
  }

  let {
    stage,
    teams,
    query = '',
    myTeamId = null,
    picks,
    points = {},
    lockedMatchIds = [],
    onPick,
  }: Props = $props()

  const q = $derived(query.trim().toLowerCase())

  function isFaded(teamId: string | null) {
    if (!q) return false
    const team = teamId ? teams[teamId] : null
    return !team || ![team.name, team.tag].filter(Boolean).join(' ').toLowerCase().includes(q)
  }

  const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
  const timeFmt = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

  /** The day once it is decided; the start time too while it is still to come. */
  function when(slot: StageSlot) {
    if (slot.live) return 'Live'
    if (!slot.at) return ''
    return (slot.winnerId ? dateFmt : timeFmt).format(new Date(slot.at))
  }

  function canPick(slot: StageSlot) {
    return Boolean(
      onPick &&
      slot.matchId &&
      slot.teamAId &&
      slot.teamBId &&
      !slot.winnerId &&
      !slot.live &&
      !lockedMatchIds.includes(slot.matchId)
    )
  }

  function headNote(slot: StageSlot) {
    const worth = slot.matchId ? points[slot.matchId] : undefined
    return [when(slot), worth ? `${worth} pt${worth === 1 ? '' : 's'}` : '']
      .filter(Boolean)
      .join(' · ')
  }

  const nameOf = (teamId: string | null) =>
    teamId ? (teams[teamId]?.name ?? 'Unknown team') : 'TBD'
</script>

<!-- A full bracket scrolls inside its own box; the short stages stack on a phone instead. -->
<div class={['scroll', stage.layout]} {@attach scrollFade}>
  <div class="flow">
    {#each stage.rounds as round, r (round.name)}
      <div class={['round', { linked: stage.rounds[r - 1]?.connected }]}>
        <h3 class="round-label">{round.name}</h3>
        <div class={['slots', { 'conn-merge': round.connected }]}>
          {#each round.slots as slot (slot.id)}
            <div class="slot">{@render series(slot)}</div>
          {/each}
        </div>
      </div>
    {/each}
    <div class="round result">
      <h3 class="round-label">Result</h3>
      <ul class="slots outcomes">
        {#each stage.outcomes as outcome, i (i)}{@render result(outcome)}{/each}
      </ul>
    </div>
  </div>
</div>

{#snippet series(slot: StageSlot)}
  {const open = $derived(canPick(slot))}
  {const pick = $derived(slot.matchId ? (picks?.[slot.matchId] ?? null) : null)}
  <!-- Buttons can't sit inside a link, so a match only links where nothing is picked. -->
  {const href = $derived(slot.matchId && !onPick ? `/matches/${slot.matchId}` : undefined)}
  <svelte:element this={href ? 'a' : 'div'} {href} class="series">
    <div class="series-head">
      <span class="series-label"
        >{slot.label}{#if slot.forfeit}&nbsp;· Forfeit{/if}</span
      >
      <span class={{ live: slot.live }}>{headNote(slot)}</span>
    </div>
    {#each [slot.teamAId, slot.teamBId] as teamId, index (index)}
      {const picked = $derived(Boolean(teamId) && teamId === pick)}
      {const won = $derived(Boolean(teamId) && teamId === slot.winnerId)}
      <svelte:element
        this={open ? 'button' : 'div'}
        type={open ? 'button' : undefined}
        role={open ? 'button' : undefined}
        aria-pressed={open ? picked : undefined}
        aria-label={open ? `Pick ${nameOf(teamId)}` : undefined}
        onclick={open ? () => onPick?.(slot.matchId!, picked ? null : teamId) : undefined}
        class={[
          'team',
          {
            win: won,
            lose: Boolean(slot.winnerId) && !won,
            tbd: !teamId,
            mine: Boolean(myTeamId) && teamId === myTeamId,
            faded: isFaded(teamId),
            pickable: open,
            'is-pick': picked && !slot.winnerId,
            'is-hit': picked && won,
            'is-miss': picked && Boolean(slot.winnerId) && !won,
          },
        ]}
        title={teamId ? nameOf(teamId) : undefined}
      >
        {@render team(teamId)}
        {#if picked}
          {#if !slot.winnerId}
            <span class="mark mk-pick" role="img" aria-label="Your pick">●</span>
          {:else if won}
            <span class="mark mk-hit" role="img" aria-label="Pick won">✓</span>
          {:else}
            <span class="mark mk-miss" role="img" aria-label="Pick lost">✕</span>
          {/if}
        {/if}
        <span class="score">{(index === 0 ? slot.scoreA : slot.scoreB) ?? ''}</span>
      </svelte:element>
    {/each}
  </svelte:element>
{/snippet}

{#snippet team(teamId: string | null)}
  {const info = $derived(teamId ? teams[teamId] : null)}
  {#if info?.logo_url}
    <img src={info.logo_url} alt="" class="logo" />
  {:else}
    <span class="logo logo-blank"></span>
  {/if}
  <span class="name">{info?.tag ?? nameOf(teamId)}</span>
{/snippet}

{#snippet result(outcome: StageOutcome)}
  <li class="outcome">
    <div class="series-head">
      <span class="series-label">{outcome.label}</span>
      {#if outcome.record}<span>{outcome.record}</span>{/if}
    </div>
    <div
      class={[
        'team',
        {
          tbd: !outcome.teamId,
          mine: Boolean(myTeamId) && outcome.teamId === myTeamId,
          faded: isFaded(outcome.teamId),
        },
      ]}
      title={outcome.teamId ? nameOf(outcome.teamId) : undefined}
    >
      {@render team(outcome.teamId)}
    </div>
  </li>
{/snippet}

<style src="./StageBracket.css"></style>
