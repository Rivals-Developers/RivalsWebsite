<!-- For captains and admins: players looking for a team, filtered, with a button that has the bot DM one. -->
<script lang="ts">
  import { MediaQuery, SvelteSet } from 'svelte/reactivity'
  import { rankIconUrlByKey } from '#lib/icons.ts'
  import { rankImageKey, rankLabel } from '#lib/ranks/ranks.ts'
  import { tick, untrack } from 'svelte'
  import { browser } from '$app/env'
  import { fromAction } from 'svelte/attachments'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { agentRole } from '#lib/agent-roles.ts'
  import { preloadPortrait } from '#lib/agent-portraits.ts'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import RoleIcon from '#lib/components/icons/RoleIcon.svelte'
  import {
    filterSubs,
    RANK_TIERS,
    ROLES,
    startsLabel,
    WEEKDAYS,
    type AvailableSub,
    type Role,
  } from '#lib/subs.ts'
  import { byFit, fitOf, lineupOf, neededSub, type Fit, type RosterPlayer } from '#lib/subs-fit.ts'
  import { AVAILABILITY_PATH, subRequestText } from '#lib/subs-message.ts'
  import type { TeamLimits } from '#lib/team-balance.ts'
  import AgentArt from './AgentArt.svelte'
  import LineupStage from './LineupStage.svelte'
  import RatingBar from './RatingBar.svelte'
  import StatDuel from './StatDuel.svelte'

  let {
    subs,
    limits,
    roster,
    alreadyAsked,
    teamId,
    sender,
  }: {
    subs: AvailableSub[]
    /** Null until the season's ratings are released. */
    limits: TeamLimits | null
    roster: RosterPlayer[]
    /** Profile ids of everyone the team asked before this page loaded. */
    alreadyAsked: string[]
    /** The team the viewer runs; null for an admin without one. */
    teamId: string | null
    /** Who the bot says is asking; null when the viewer can’t ask anyone. */
    sender: { captain: string; team: string; discord: string | null } | null
  } = $props()

  // The picks live in the link, so a refresh or a shared link keeps them.
  const link = untrack(() => page.url.searchParams)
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

  const mobile = new MediaQuery('(max-width: 900px)')
  let sheet = $state<HTMLDialogElement>()
  let query = $state('')
  const listed = (limit: { minRank: string; maxRank: string; role: Role | '' }) =>
    filterSubs(subs, {
      ...limit,
      day: anyDay ? Number(anyDay) : null,
    })
  const shown = $derived(listed({ minRank, maxRank, role }))
  const lineup = $derived(lineupOf(roster, outId, playingIds))
  /** Ratings are checked against a lineup, so the captain picks one first. */
  const missing = $derived(
    !!teamId && !!limits && (lineup.status === 'pick-out' || lineup.status === 'pick-playing')
  )
  const out = $derived(lineup.status !== 'short' ? roster.find((p) => p.id === outId) : undefined)
  /** Read from the agent they play most. */
  const outRole = $derived(agentRole(out?.mainAgent ?? null))
  const wantedRole = $derived(role || outRole)
  const canFilterFits = $derived(!!teamId && !!limits && lineup.status === 'ready')
  let asking = $state<string | null>(null)
  const askedNow = new SvelteSet<string>()
  let failure = $state<{ id: string; text: string } | null>(null)
  const wasAsked = (sub: AvailableSub) =>
    askedNow.has(sub.profileId) || alreadyAsked.includes(sub.profileId)
  const canAsk = (sub: AvailableSub) => sub.canMessage && !wasAsked(sub)
  const NO_FIT = 'Breaks a limit in this lineup'

  const groups = $derived.by(() => {
    const term = query.trim().toLowerCase()
    const checked = shown
      .filter(
        (sub) => !term || [sub.name, sub.riotId].some((name) => name?.toLowerCase().includes(term))
      )
      .map((sub) => ({ sub, fit: teamId ? fitOf(sub, lineup, limits) : null }))
    if (teamId && limits) checked.sort(byFit)
    // Sorting keeps ties in order, so each group stays best first within these two halves.
    if (teamId) checked.sort((a, b) => Number(canAsk(b.sub)) - Number(canAsk(a.sub)))
    const bucket = (): typeof checked => []
    const buckets = {
      best: bucket(),
      rest: bucket(),
      unsure: bucket(),
      no: bucket(),
    }
    for (const row of checked) {
      const { sub, fit } = row
      if (onlyFits && canFilterFits && fit?.kind !== 'yes') continue
      if (fit?.kind === 'no') buckets.no.push(row)
      else if (fit?.kind === 'unsure') buckets.unsure.push(row)
      else if (teamId && wantedRole && sub.roles.includes(wantedRole) && canAsk(sub))
        buckets.best.push(row)
      else buckets.rest.push(row)
    }
    const { best, rest, unsure, no } = buckets
    // Without ratings to check, nobody is known to fit.
    const restTitle = !rest[0]?.fit ? 'Available' : best.length ? 'Also fit' : 'Fits'
    return (
      [
        ['Best matches', best],
        [restTitle, rest],
        ['Check with an admin', unsure],
        [NO_FIT, no],
      ] as const
    ).filter(([, items]) => items.length)
  })
  const rows = $derived(groups.flatMap(([, items]) => items))
  let pickedId = $state('')
  /** Until one is picked, the best fit for whoever they cover for. */
  const picked = $derived(
    missing ? null : (rows.find((r) => r.sub.profileId === pickedId) ?? rows[0] ?? null)
  )
  /** Who to try after the one shown was asked. */
  const nextUp = $derived(rows.find((r) => canAsk(r.sub) && r.fit?.kind !== 'no')?.sub ?? null)
  const askedText = $derived.by(() => {
    const ids = new Set([...alreadyAsked, ...askedNow])
    const names = [...ids].flatMap((id) => subs.find((s) => s.profileId === id)?.name ?? [])
    const gone = ids.size - names.length
    return [names.join(', '), gone && `${gone} no longer listed`].filter(Boolean).join(' and ')
  })
  const preview = $derived(
    teamId && sender
      ? subRequestText({
          captain: sender.captain,
          team: sender.team,
          replyTo: `@${sender.discord ?? sender.captain}`,
          teamUrl: `${page.url.origin}/teams/${teamId}`,
          availabilityUrl: `${page.url.origin}${AVAILABILITY_PATH}`,
        })
      : null
  )
  const unratedTeam = $derived(
    lineup.status === 'ready' && lineup.others.some((p) => p.rating === null)
  )

  /** What would help when no available sub fits, whatever the filters are hiding. */
  const noFit = $derived.by(() => {
    if (!teamId || !limits || lineup.status !== 'ready' || unratedTeam) return null
    const fits = listed({ minRank: '', maxRank: '', role: '' }).map((sub) =>
      fitOf(sub, lineup, limits)
    )
    if (fits.some((fit) => fit?.kind === 'yes')) return null
    const over = fits.filter((fit) => fit?.kind === 'no').length
    const unsure = fits.length - over
    return {
      why: [
        over && `${over} ${over === 1 ? 'breaks' : 'break'} a rating limit`,
        unsure && `${unsure} to check with an admin`,
      ]
        .filter(Boolean)
        .join(' · '),
      need: neededSub(lineup.others, limits),
    }
  })

  /** The sub that many places along from the one shown, wrapping around. */
  function neighbor(by: 1 | -1) {
    const at = rows.findIndex((r) => r.sub.profileId === picked?.sub.profileId)
    return rows[(at + by + rows.length) % rows.length]!.sub
  }
  function step(by: 1 | -1) {
    pickedId = neighbor(by).profileId
  }

  // Once someone is picked to cover for, the captain is choosing, so have the subs either side ready.
  $effect(() => {
    if (!picked || !out || rows.length < 2) return
    preloadPortrait(neighbor(1).mainAgent)
    preloadPortrait(neighbor(-1).mainAgent)
  })

  let heading = $state<HTMLElement>()
  /** The button goes away once used, so focus moves to the new sub’s name. */
  async function tryNext(sub: AvailableSub) {
    pickedId = sub.profileId
    await tick()
    heading?.focus({ preventScroll: true })
  }
  function pick(sub: AvailableSub) {
    pickedId = sub.profileId
    sheet?.close()
  }
  const moreSet = $derived([anyDay, minRank, maxRank].filter(Boolean).length)
  const filtered = $derived(!!(query || role || minRank || maxRank || onlyFits || anyDay))
  function resetFilters() {
    role = ''
    minRank = ''
    maxRank = ''
    anyDay = ''
    query = ''
    onlyFits = false
  }
  let lastOut = untrack(() => outId)
  /** A search or role was for whoever was being covered for before. */
  function lineupChanged() {
    if (outId !== lastOut) {
      lastOut = outId
      query = ''
      role = ''
    }
    saveLink()
  }
  function saveLink() {
    if (!browser) return
    const url = new URL(window.location.href)
    const picks = { out: outId, playing: playingIds.join(',') }
    for (const [key, value] of Object.entries(picks)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    window.history.replaceState(window.history.state, '', url)
  }

  // One form serves every sub, so who was asked comes from what was sent.
  const ask: SubmitFunction = ({ formData }) => {
    const id = String(formData.get('profile_id'))
    asking = id
    failure = null
    return async ({ result }) => {
      asking = null
      if (result.type === 'success') {
        if (picked?.sub.profileId === id) pickedId = id
        askedNow.add(id)
      } else
        failure = {
          id,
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

<section class="finder" aria-label="Find a sub">
  {#if askedText}<p class="asked">Asked to join: {askedText}</p>{/if}

  {#if noFit}
    <section class="no-fit" aria-labelledby="no-fit-title">
      <h2 id="no-fit-title">Nobody listed is a sure fit</h2>
      <p>{noFit.need}</p>
      {#if noFit.why}<p class="dim">{noFit.why}</p>{/if}
    </section>
  {/if}

  {#if teamId}
    <LineupStage
      {roster}
      {lineup}
      sub={picked?.sub ?? null}
      fit={picked?.fit ?? null}
      canStep={!!picked && rows.length > 1}
      rated={!!limits}
      bind:outId
      bind:playingIds
      onpick={lineupChanged}
      onstep={step}
      tools={missing ? undefined : browse}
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

  {#if !missing}
    {#if !teamId}{@render browse()}{/if}
    {#if mobile.current && !picked}
      <div class="nobody-listed">{@render nobody()}{@render clear()}</div>
    {/if}
    <div class={['columns', { one: !picked }]}>
      {#if picked}
        {const { sub, fit } = $derived(picked)}
        <section class="picked" aria-label="Picked sub">
          <div class="call">
            <div class="call-text">
              <h2 bind:this={heading} tabindex="-1">
                <small class="position">{rows.indexOf(picked) + 1} of {rows.length}</small>
                <a href={resolve('/players/[id]', { id: sub.profileId })}>{sub.name}</a>
                {#if sub.riotId && sub.riotId !== sub.name}<span class="dim">{sub.riotId}</span
                  >{/if}
              </h2>
              {#if !mobile.current}{@render verdict(sub, fit)}{/if}
              <ul class="about">
                {#each sub.roles as name (name)}
                  <li><RoleIcon role={name} size={15} />{name}</li>
                {:else}
                  <li>No roles picked</li>
                {/each}
                <li>{sub.days.map((d) => WEEKDAYS[d]).join(', ')}</li>
                <li>{startsLabel(sub)}</li>
                {#if sub.discord}<li>Discord: {sub.discord}</li>{/if}
              </ul>
            </div>
            {#if teamId}
              <form method="POST" action="?/ask" {@attach fromAction(enhance, () => ask)}>
                <input type="hidden" name="profile_id" value={sub.profileId} />
                {#if mobile.current}{@render verdict(sub, fit)}{@render outcome(sub)}{/if}
                <button type="submit" class="primary go" disabled={!canAsk(sub) || asking !== null}>
                  {wasAsked(sub)
                    ? `Asked ${sub.name}`
                    : asking === sub.profileId
                      ? 'Asking…'
                      : `Ask ${sub.name} to join`}
                </button>
              </form>
            {/if}
            {#if !mobile.current}{@render outcome(sub)}{/if}
            {#if preview && canAsk(sub)}
              <details class="preview">
                <summary>Preview the message</summary>
                <blockquote>{preview}</blockquote>
                <p class="dim">The bot sends this on Discord, once per player.</p>
              </details>
            {/if}
          </div>
          {#if mobile.current}
            <details>
              <summary>Compare player stats</summary><StatDuel {out} {sub} rated={!!limits} />
            </details>
          {:else}
            <StatDuel {out} {sub} rated={!!limits} />
          {/if}
        </section>
      {/if}
      {#if mobile.current}
        <dialog bind:this={sheet} aria-label="Available subs">
          <button type="button" class="quiet close-sheet" onclick={() => sheet?.close()}
            >Done</button
          >
          {@render bench()}
        </dialog>
      {:else}
        {@render bench()}
      {/if}
    </div>
  {/if}
</section>

{#snippet browse()}
  {#if mobile.current}
    <button type="button" class="quiet browse" onclick={() => sheet?.showModal()}
      >Browse subs ({rows.length})</button
    >
  {/if}
{/snippet}

{#snippet verdict(sub: AvailableSub, fit: Fit | null)}
  {#if fit}
    <p class="fit {fit.kind}" role="status">
      {fit.text}
      {#if fit.kind === 'no'}<span class="why">They may still cover for another teammate.</span
        >{/if}
      {#if out && outRole && fit.kind !== 'no' && sub.roles.includes(outRole)}
        <span class="why">Plays {outRole}, like {out.name}.</span>
      {/if}
    </p>
  {/if}
{/snippet}

{#snippet outcome(sub: AvailableSub)}
  {#if failure?.id === sub.profileId}
    <p class="message bad" role="alert">{failure.text}</p>
  {:else if askedNow.has(sub.profileId)}
    <p class="message" role="status">
      The bot sent {sub.name} your Discord name. Once you both agree, ask an admin to add them to your
      roster.
    </p>
  {:else if wasAsked(sub)}
    <p class="message dim">Your team already asked {sub.name} to join.</p>
  {:else if teamId && !sub.canMessage}
    <p class="message dim">No Discord linked, so the bot can’t message them.</p>
  {/if}
  {#if wasAsked(sub) && nextUp}
    <button type="button" class="quiet next-up" onclick={() => tryNext(nextUp)}
      >Try {nextUp.name} next</button
    >
  {/if}
{/snippet}

{#snippet nobody()}
  <EmptyState
    size="sm"
    title={!subs.length ? 'Nobody is looking for a team yet' : 'No matching subs'}
    text={filtered && subs.length
      ? 'Try clearing filters.'
      : 'Players without a team can list themselves on this page.'}
  />
{/snippet}

{#snippet clear()}
  {#if filtered}
    <button class="change" type="button" onclick={resetFilters}>Clear filters</button>
  {/if}
{/snippet}

{#snippet bench()}
  <section class="bench" aria-labelledby="subs-title">
    <div class="bench-head">
      <h2 id="subs-title">Available subs</h2>
      <span class="dim" aria-live="polite">{rows.length} of {subs.length}</span>
    </div>
    <p class="hint">Players without a team this season.</p>
    <label class="field"
      >Search players<input type="search" placeholder="Name or Riot ID" bind:value={query} /></label
    >
    <div class="roles" role="group" aria-label="Role">
      {#each ROLES as name (name)}
        <button
          type="button"
          aria-pressed={role === name}
          onclick={() => {
            role = role === name ? '' : name
            pickedId = ''
          }}><RoleIcon role={name} size={20} />{name}</button
        >
      {/each}
    </div>
    <details class="more">
      <summary>More filters{moreSet ? ` (${moreSet} on)` : ''}</summary>
      <div class="filters">
        <label class="field">
          Day
          <select bind:value={anyDay}>
            <option value="">Any day</option>
            {#each WEEKDAYS as label, n (n)}<option value={String(n)}>{label}</option>{/each}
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
    </details>
    {#if teamId && limits}
      <label class="only-fits">
        <input type="checkbox" bind:checked={onlyFits} disabled={!canFilterFits} />
        Only show subs who fit
      </label>
    {/if}
    {@render clear()}
    {#each groups as [title, items] (title)}
      {#if title === NO_FIT}
        <details open={groups.length === 1}>
          <summary>{title} ({items.length})</summary>{@render cards(items)}
        </details>
      {:else}
        <h3>{title} · {items.length}</h3>
        {@render cards(items)}
      {/if}
    {:else}
      {@render nobody()}
    {/each}
  </section>
{/snippet}

{#snippet cards(items: typeof rows)}
  <ul class="chips">
    {#each items as { sub, fit } (sub.profileId)}
      {const icon = $derived(rankIconUrlByKey(rankImageKey(sub.rank)))}
      <li>
        <button
          type="button"
          class="chip {fit?.kind ?? ''}"
          aria-pressed={sub === picked?.sub}
          onpointerenter={() => teamId && preloadPortrait(sub.mainAgent)}
          onclick={() => pick(sub)}
        >
          <span class="face"><AgentArt agent={sub.mainAgent} size="icon" /></span>
          <span class="chip-text">
            <span class="chip-name">{sub.name}</span>
            <span class="chip-roles">
              {#each sub.roles as name (name)}
                <span><RoleIcon role={name} size={15} />{name}</span>
              {/each}
            </span>
            <span class="chip-tag">
              {#if fit}{fit.tag}{:else}
                {#if icon}<img src={icon} width="19" height="19" alt="" />{/if}
                {rankLabel(sub.rank) ?? 'No rank'}{teamId ? '' : ` · ${startsLabel(sub)}`}
              {/if}
            </span>
          </span>
          {#if wasAsked(sub)}<span class="badge">Asked</span>
          {:else if teamId && !sub.canMessage}<span class="badge">No Discord</span>{/if}
        </button>
      </li>
    {/each}
  </ul>
{/snippet}
