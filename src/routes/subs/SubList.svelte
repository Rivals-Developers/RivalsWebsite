<!-- For captains and admins: who can sub, filtered, with a button that has the bot DM them. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { browser } from '$app/env'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import RoleIcon from '#lib/components/icons/RoleIcon.svelte'
  import { leagueTime } from '#lib/meta.ts'
  import { agentIconUrl, rankIconUrlByKey } from '#lib/icons.ts'
  import { rankImageKey, rankLabel } from '#lib/ranks/ranks.ts'
  import {
    filterSubs,
    RANK_TIERS,
    ROLES,
    startsLabel,
    WEEKDAYS,
    type AvailableSub,
    type Role,
  } from '#lib/subs.ts'

  import {
    byFit,
    fitOf,
    lineupOf,
    missingPick,
    type PlayerFacts,
    type PlayerStats,
    type RosterPlayer,
    type TeamMatch,
  } from '#lib/subs-fit.ts'
  import type { TeamLimits } from '#lib/team-balance.ts'
  import LineupPicker from './LineupPicker.svelte'

  type Match = TeamMatch & { id: string; opponentId: string }
  let {
    subs,
    limits,
    roster,
    matches,
    alreadyAsked,
    teamId,
  }: {
    subs: AvailableSub[]
    /** Null until the season's ratings are released. */
    limits: TeamLimits | null
    roster: RosterPlayer[]
    matches: Match[]
    /** `matchId:profileId` of everyone the team asked before this page loaded. */
    alreadyAsked: string[]
    /** The team the viewer runs; null for an admin without one. */
    teamId: string | null
  } = $props()

  // The picks live in the link, so a refresh or a shared link keeps them.
  const link = untrack(() => page.url.searchParams)
  let matchId = $state(
    untrack(() => (matches.find((m) => m.id === link.get('match')) ?? matches[0])?.id ?? '')
  )
  const onRoster = (id: string) => untrack(() => roster.some((p) => p.id === id))
  let outId = $state([link.get('out') ?? ''].find(onRoster) ?? '')
  let playingIds = $state(
    (link.get('playing') ?? '').split(',').filter((id) => onRoster(id) && id !== outId)
  )
  let onlyFits = $state(false)
  let role = $state<Role | ''>('')
  let minRank = $state('')
  let maxRank = $state('')
  let anyDay = $state('')

  const match = $derived(matches.find((m) => m.id === matchId) ?? null)
  const shown = $derived(
    filterSubs(subs, {
      minRank,
      maxRank,
      role,
      // Picking a match sets the day and time; without one the day can be chosen directly.
      day: !match && anyDay ? Number(anyDay) : null,
      scheduledAt: match?.scheduledAt ?? null,
      teamIds: match && teamId ? [match.opponentId, teamId] : [],
    })
  )
  const lineup = $derived(lineupOf(roster, outId, playingIds))
  const missing = $derived(match ? missingPick(lineup, limits) : null)
  const out = $derived(match && limits ? roster.find((p) => p.id === outId) : undefined)
  const canFilterFits = $derived(!!match && !!limits && lineup.status === 'ready')
  const rows = $derived.by(() => {
    if (!match) return shown.map((sub) => ({ sub, fit: null }))
    const checked = shown.map((sub) => ({ sub, fit: fitOf(sub, match, lineup, limits) }))
    if (limits) checked.sort(byFit)
    return onlyFits && canFilterFits ? checked.filter((r) => r.fit?.kind === 'yes') : checked
  })

  function saveLink() {
    if (!browser) return
    const url = new URL(window.location.href)
    const picks = { match: matchId, out: outId, playing: playingIds.join(',') }
    for (const [key, value] of Object.entries(picks)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    window.history.replaceState(window.history.state, '', url)
  }

  let asking = $state<string | null>(null)
  const askedNow = new SvelteSet<string>()
  let failure = $state<{ key: string; text: string } | null>(null)
  const wasAsked = (key: string) => askedNow.has(key) || alreadyAsked.includes(key)
  const keyOf = (sub: AvailableSub) => `${matchId}:${sub.profileId}`

  function ask(sub: AvailableSub): SubmitFunction {
    return () => {
      const key = keyOf(sub)
      asking = key
      failure = null
      return async ({ result }) => {
        asking = null
        if (result.type === 'success') askedNow.add(key)
        else
          failure = {
            key,
            text:
              result.type === 'failure'
                ? String(result.data?.error ?? 'That didn’t send. Try again.')
                : result.type === 'error'
                  ? (result.error?.message ?? 'That didn’t send. Try again.')
                  : 'That didn’t send. Try again.',
          }
      }
    }
  }
</script>

<section class="sheet" aria-labelledby="subs-title">
  <div class="sheet-head">
    <h2 class="sheet-title" id="subs-title">Available subs</h2>
    <span class="sheet-note" aria-live="polite">{rows.length} of {subs.length}</span>
  </div>
  <div class="sheet-body">
    <div class="row filters">
      {#if matches.length}
        <label class="field grow">
          Match
          <select bind:value={matchId} onchange={saveLink}>
            {#each matches as m (m.id)}
              <option value={m.id}>vs {m.opponent}, {leagueTime(m.scheduledAt)}</option>
            {/each}
          </select>
        </label>
      {:else}
        <label class="field">
          Day
          <select bind:value={anyDay}>
            <option value="">Any day</option>
            {#each WEEKDAYS as label, n (n)}<option value={String(n)}>{label}</option>{/each}
          </select>
        </label>
      {/if}
      <label class="field">
        Role
        <select bind:value={role}>
          <option value="">Any</option>
          {#each ROLES as name (name)}<option value={name}>{name}</option>{/each}
        </select>
      </label>
      <label class="field">
        Lowest rank
        <select bind:value={minRank}>
          <option value="">Any</option>
          {#each RANK_TIERS as tier (tier)}<option value={tier}>{tier}</option>{/each}
        </select>
      </label>
      <label class="field">
        Highest rank
        <select bind:value={maxRank}>
          <option value="">Any</option>
          {#each RANK_TIERS as tier (tier)}<option value={tier}>{tier}</option>{/each}
        </select>
      </label>
    </div>
    {#if teamId && !matches.length}
      <p class="hint">
        Your team has no upcoming match with a time set, so the bot can’t message anyone yet.
      </p>
    {/if}

    {#if match && limits}
      <LineupPicker {roster} {lineup} {limits} bind:outId bind:playingIds onpick={saveLink} />
      <label class="only-fits">
        <input type="checkbox" bind:checked={onlyFits} disabled={!canFilterFits} />
        Only show subs who fit
      </label>
    {/if}

    {#if out || rows.length}
      <ul class="subs">
        {#if out}
          <li class="sub out">
            <div class="who">
              {@render name(out, out.profileId)}
              <span class="dim">Out for this match</span>
            </div>
            {@render facts(out)}
            {@render stats(out)}
          </li>
        {/if}
        {#each rows as { sub, fit } (sub.profileId)}
          {@const key = keyOf(sub)}
          <li class="sub">
            <div class="who">
              {@render name(sub, sub.profileId)}
              <span class="dim">{sub.team ? `On ${sub.team.name}` : 'No team this season'}</span>
              {#if sub.roles.length}
                <ul class="roles" aria-label="Roles">
                  {#each sub.roles as name (name)}
                    <li class="role"><RoleIcon role={name} size={13} />{name}</li>
                  {/each}
                </ul>
              {:else}
                <span class="dim">No roles picked</span>
              {/if}
            </div>
            {@render facts(sub)}
            {@render stats(sub)}
            <div class="when">
              <span>{sub.days.map((d) => WEEKDAYS[d]).join(', ')}</span>
              <span class="dim">{startsLabel(sub)}</span>
              {#if sub.discord}<span class="dim">Discord: {sub.discord}</span>{/if}
            </div>
            {#if match}
              <form method="POST" action="?/ask" use:enhance={ask(sub)}>
                <input type="hidden" name="profile_id" value={sub.profileId} />
                <input type="hidden" name="match_id" value={match.id} />
                <input type="hidden" name="out" value={outId} />
                {#each playingIds as id (id)}
                  <input type="hidden" name="playing" value={id} />
                {/each}
                <button
                  type="submit"
                  class="primary"
                  aria-label="Ask {sub.name} to sub"
                  title={missing}
                  disabled={!sub.canMessage ||
                    asking !== null ||
                    wasAsked(key) ||
                    !!missing ||
                    fit?.kind === 'no'}
                >
                  {wasAsked(key) ? 'Asked' : asking === key ? 'Asking…' : 'Ask to sub'}
                </button>
              </form>
            {/if}
            {#if fit}<p class="fit {fit.kind} row-message">{fit.text}</p>{/if}
            {#if failure?.key === key}
              <p class="message bad row-message" role="alert">{failure.text}</p>
            {:else if askedNow.has(key)}
              <p class="message row-message" role="status">
                The bot sent {sub.name} your Discord name. They’ll message you if they can play.
              </p>
            {:else if wasAsked(key)}
              <p class="dim row-message">Your team already asked {sub.name} about this match.</p>
            {:else if match && !sub.canMessage}
              <p class="dim row-message">No Discord linked, so the bot can’t message them.</p>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    {#if !rows.length}
      <EmptyState
        size="sm"
        title={subs.length ? 'Nobody fits' : 'Nobody is available yet'}
        text={subs.length
          ? onlyFits && canFilterFits && shown.length
            ? 'Untick “Only show subs who fit” to see everyone and why they don’t.'
            : 'Try another role, a wider rank range, or another match.'
          : 'Ask in Discord for players to add themselves on this page.'}
      />
    {/if}
  </div>
</section>

{#snippet name(player: PlayerFacts, profileId: string | null)}
  {#if profileId}
    <a href={resolve('/players/[id]', { id: profileId })} class="name">{player.name}</a>
  {:else}
    <span class="name">{player.name}</span>
  {/if}
  {#if player.riotId && player.riotId !== player.name}
    <span class="dim">{player.riotId}</span>
  {/if}
{/snippet}

{#snippet facts(player: PlayerFacts)}
  {@const rankIcon = rankIconUrlByKey(rankImageKey(player.rank))}
  <div class="facts">
    {#if limits}
      <span class="rating">
        {#if player.rating === null}
          No rating
        {:else}
          {player.rating.toFixed(2)}
          <span class="dim">{player.estimated ? 'estimated rating' : 'rating'}</span>
        {/if}
      </span>
    {/if}
    <span class="rank">
      {#if rankIcon}<img src={rankIcon} alt="" width="24" height="24" />{/if}
      {rankLabel(player.rank) ?? 'No rank on file'}
    </span>
    {#if player.peakRank}<span class="dim">Peak {rankLabel(player.peakRank)}</span>{/if}
    {#if player.oldRank}<span class="dim">From an earlier season</span>{/if}
  </div>
{/snippet}

{#snippet line({ acs, kd, maps }: PlayerStats)}
  {acs?.toFixed(0) ?? '—'} ACS, {kd?.toFixed(2) ?? '—'} K/D, {maps}
  {maps === 1 ? 'map' : 'maps'}
{/snippet}

{#snippet stats(player: PlayerFacts)}
  <div class="stats">
    {#if player.agents.length}
      <span class="agents">
        {#each player.agents as agent (agent)}
          {@const icon = agentIconUrl(agent)}
          {#if icon}
            <img src={icon} alt={agent} title={agent} width="24" height="24" />
          {:else}
            <span class="dim">{agent}</span>
          {/if}
        {/each}
      </span>
    {/if}
    {#if player.season}<span>{@render line(player.season)}</span>{/if}
    {#if player.allTime}
      <span class="dim">All time: {@render line(player.allTime)}</span>
    {/if}
    {#if !player.season && !player.allTime}<span class="dim">No league stats</span>{/if}
  </div>
{/snippet}
