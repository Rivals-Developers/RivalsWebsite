<!-- For captains and admins: who can sub, filtered, with a button that has the bot DM them. -->
<script lang="ts">
  import { untrack } from 'svelte'
  import { SvelteSet } from 'svelte/reactivity'
  import { browser } from '$app/env'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { preloadPortrait } from '#lib/agent-portraits.ts'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import RoleIcon from '#lib/components/icons/RoleIcon.svelte'
  import { leagueTime } from '#lib/meta.ts'
  import { rankLabel } from '#lib/ranks/ranks.ts'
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
    type RosterPlayer,
    type TeamMatch,
  } from '#lib/subs-fit.ts'
  import type { TeamLimits } from '#lib/team-balance.ts'
  import AgentArt from './AgentArt.svelte'
  import LineupStage from './LineupStage.svelte'
  import RatingBar from './RatingBar.svelte'
  import StatDuel from './StatDuel.svelte'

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
  const out = $derived(
    match && lineup.status !== 'short' ? roster.find((p) => p.id === outId) : undefined
  )
  const canFilterFits = $derived(!!match && !!limits && lineup.status === 'ready')
  const rows = $derived.by(() => {
    if (!match) return shown.map((sub) => ({ sub, fit: null }))
    const checked = shown.map((sub) => ({ sub, fit: fitOf(sub, match, lineup, limits) }))
    if (limits) checked.sort(byFit)
    return onlyFits && canFilterFits ? checked.filter((r) => r.fit?.kind === 'yes') : checked
  })

  let pickedId = $state('')
  /** Until one is picked, the best fit for whoever is out. */
  const picked = $derived(rows.find((r) => r.sub.profileId === pickedId) ?? rows[0] ?? null)
  const unratedTeam = $derived(
    lineup.status === 'ready' && lineup.others.some((p) => p.rating === null)
  )

  /** The sub that many places along from the one shown, wrapping around. */
  function neighbor(by: 1 | -1) {
    const at = rows.findIndex((r) => r.sub.profileId === picked?.sub.profileId)
    return rows[(at + by + rows.length) % rows.length]!.sub
  }
  function step(by: 1 | -1) {
    pickedId = neighbor(by).profileId
  }

  // Once someone is out, the captain is choosing, so have the subs either side ready.
  $effect(() => {
    if (!out || rows.length < 2) return
    preloadPortrait(neighbor(1).mainAgent)
    preloadPortrait(neighbor(-1).mainAgent)
  })

  let finder: HTMLElement
  function pick(sub: AvailableSub) {
    pickedId = sub.profileId
    // In one column the list is far below what a pick changes, so go back up to it.
    if (window.matchMedia('(max-width: 900px)').matches) finder.scrollIntoView()
  }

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

  // One form serves every sub, so who was asked comes from what was sent.
  const ask: SubmitFunction = ({ formData }) => {
    const key = `${formData.get('match_id')}:${formData.get('profile_id')}`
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
</script>

<section class="finder" aria-label="Find a sub" bind:this={finder}>
  {#if matches.length}
    <label class="field match">
      Match
      <select bind:value={matchId} onchange={saveLink}>
        {#each matches as m (m.id)}
          <option value={m.id}>vs {m.opponent}, {leagueTime(m.scheduledAt)}</option>
        {/each}
      </select>
    </label>
  {:else if teamId}
    <p class="hint">
      Your team has no upcoming match with a time set, so the bot can’t message anyone yet.
    </p>
  {/if}

  {#if match}
    <LineupStage
      {roster}
      {lineup}
      sub={picked?.sub ?? null}
      fit={picked?.fit ?? null}
      canStep={rows.length > 1}
      rated={!!limits}
      bind:outId
      bind:playingIds
      onpick={saveLink}
      onstep={step}
    />
    {#if limits && lineup.status === 'ready' && !unratedTeam}
      <RatingBar
        others={lineup.others}
        sub={picked?.sub ?? null}
        fit={picked?.fit ?? null}
        {limits}
      />
    {/if}
  {/if}

  {#if picked}
    {@const { sub, fit } = picked}
    {@const key = keyOf(sub)}
    <div class="call">
      <div class="call-text">
        <h2>
          <a href={resolve('/players/[id]', { id: sub.profileId })}>{sub.name}</a>
          {#if sub.riotId && sub.riotId !== sub.name}<span class="dim">{sub.riotId}</span>{/if}
        </h2>
        {#if fit}
          <p class="fit {fit.kind}" role="status">{fit.text}</p>
        {:else if missing}
          <p class="fit" role="status">{missing}</p>
        {/if}
        <ul class="about">
          {#each sub.roles as name (name)}
            <li><RoleIcon role={name} size={15} />{name}</li>
          {:else}
            <li>No roles picked</li>
          {/each}
          <li>{sub.days.map((d) => WEEKDAYS[d]).join(', ')}</li>
          <li>{startsLabel(sub)}</li>
          <li>{sub.team ? `On ${sub.team.name}` : 'No team this season'}</li>
          {#if sub.discord}<li>Discord: {sub.discord}</li>{/if}
        </ul>
      </div>
      {#if match}
        <form method="POST" action="?/ask" use:enhance={ask}>
          <input type="hidden" name="profile_id" value={sub.profileId} />
          <input type="hidden" name="match_id" value={match.id} />
          <input type="hidden" name="out" value={outId} />
          {#each playingIds as id (id)}<input type="hidden" name="playing" value={id} />{/each}
          <button
            type="submit"
            class="primary go"
            disabled={!sub.canMessage ||
              asking !== null ||
              wasAsked(key) ||
              !!missing ||
              fit?.kind === 'no'}
          >
            {wasAsked(key)
              ? `Asked ${sub.name}`
              : asking === key
                ? 'Asking…'
                : `Ask ${sub.name} to sub`}
          </button>
        </form>
      {/if}
      {#if failure?.key === key}
        <p class="message bad" role="alert">{failure.text}</p>
      {:else if askedNow.has(key)}
        <p class="message" role="status">
          The bot sent {sub.name} your Discord name. They’ll message you if they can play.
        </p>
      {:else if wasAsked(key)}
        <p class="message dim">Your team already asked {sub.name} about this match.</p>
      {:else if match && !sub.canMessage}
        <p class="message dim">No Discord linked, so the bot can’t message them.</p>
      {/if}
    </div>
  {/if}

  <div class="columns" class:one={!picked}>
    {#if picked}<StatDuel {out} sub={picked.sub} rated={!!limits} />{/if}
    <section class="bench" aria-labelledby="subs-title">
      <div class="bench-head">
        <h2 id="subs-title">Available subs</h2>
        <span class="dim" aria-live="polite">{rows.length} of {subs.length}</span>
      </div>
      <div class="filters">
        {#if !match}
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
      {#if match && limits}
        <label class="only-fits">
          <input type="checkbox" bind:checked={onlyFits} disabled={!canFilterFits} />
          Only show subs who fit
        </label>
      {/if}
      {#if rows.length}
        <ul class="chips">
          {#each rows as { sub, fit } (sub.profileId)}
            <li>
              <button
                type="button"
                class="chip {fit?.kind ?? ''}"
                aria-pressed={sub === picked?.sub}
                onpointerenter={() => match && preloadPortrait(sub.mainAgent)}
                onclick={() => pick(sub)}
              >
                <span class="face"><AgentArt agent={sub.mainAgent} size="icon" /></span>
                <span class="chip-text">
                  <span class="chip-name">{sub.name}</span>
                  <span class="chip-tag">
                    {#if wasAsked(keyOf(sub))}
                      Asked
                    {:else}
                      {fit?.tag ?? sub.rating?.toFixed(2) ?? rankLabel(sub.rank) ?? 'No rank'}
                    {/if}
                  </span>
                </span>
                <span class="chip-roles">
                  {#each sub.roles as name (name)}
                    <span title={name}>
                      <RoleIcon role={name} size={15} /><span class="sr-only">{name}</span>
                    </span>
                  {/each}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {:else}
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
    </section>
  </div>
</section>
