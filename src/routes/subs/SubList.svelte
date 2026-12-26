<!-- For captains and admins: who can sub, filtered, with a button that has the bot DM them. -->
<script lang="ts">
  import { MediaQuery, SvelteSet } from 'svelte/reactivity'
  import { rankIconUrlByKey } from '#lib/icons.ts'
  import { rankImageKey, rankLabel } from '#lib/ranks/ranks.ts'
  import { tick, untrack } from 'svelte'
  import { browser } from '$app/env'
  import { enhance, type SubmitFunction } from '$app/forms'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'
  import { agentRole } from '#lib/agent-roles.ts'
  import { preloadPortrait } from '#lib/agent-portraits.ts'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import RoleIcon from '#lib/components/icons/RoleIcon.svelte'
  import { leagueTime } from '#lib/meta.ts'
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
    neededSub,
    type Fit,
    type RosterPlayer,
    type TeamMatch,
  } from '#lib/subs-fit.ts'
  import { AVAILABILITY_PATH, subRequestText } from '#lib/subs-message.ts'
  import type { TeamLimits } from '#lib/team-balance.ts'
  import AgentArt from './AgentArt.svelte'
  import LineupStage from './LineupStage.svelte'
  import RatingBar from './RatingBar.svelte'
  import StatDuel from './StatDuel.svelte'

  type Match = TeamMatch & { id: string; opponentId: string; opponentLogo?: string | null }
  let {
    subs,
    limits,
    roster,
    matches,
    alreadyAsked,
    teamId,
    sender,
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
    /** Who the bot says is asking; null when the viewer can’t ask anyone. */
    sender: { captain: string; team: string; discord: string | null } | null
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

  const mobile = new MediaQuery('(max-width: 900px)')
  let sheet = $state<HTMLDialogElement>()
  let query = $state('')
  const match = $derived(matches.find((m) => m.id === matchId) ?? null)
  let now = $state<number>()
  $effect(() => {
    if (!match) return
    now = Date.now()
    const timer = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(timer)
  })
  const minutes = $derived(
    match && now ? Math.ceil((Date.parse(match.scheduledAt) - now) / 60000) : null
  )
  function countdown(value: number) {
    if (value <= 0) return 'Scheduled start reached'
    if (value >= 1440)
      return `Starts in ${Math.floor(value / 1440)}d ${Math.floor((value % 1440) / 60)}h`
    if (value < 60) return `Starts in ${value}m`
    return `Starts in ${Math.floor(value / 60)}h ${value % 60}m`
  }
  /** The server refuses to ask about a match that has started. */
  const started = $derived(minutes !== null && minutes <= 0)
  const listed = (limit: { minRank: string; maxRank: string; role: Role | '' }) =>
    filterSubs(subs, {
      ...limit,
      // Picking a match sets the day and time; without one the day can be chosen directly.
      day: !match && anyDay ? Number(anyDay) : null,
      scheduledAt: match?.scheduledAt ?? null,
      teamIds: match && teamId ? [match.opponentId, teamId] : [],
    })
  const shown = $derived(listed({ minRank, maxRank, role }))
  const lineup = $derived(lineupOf(roster, outId, playingIds))
  const missing = $derived(match ? missingPick(lineup, limits) : null)
  const out = $derived(
    match && lineup.status !== 'short' ? roster.find((p) => p.id === outId) : undefined
  )
  /** Read from the agent they play most. */
  const outRole = $derived(agentRole(out?.mainAgent ?? null))
  const wantedRole = $derived(role || outRole)
  const canFilterFits = $derived(!!match && !!limits && lineup.status === 'ready')
  let asking = $state<string | null>(null)
  const askedNow = new SvelteSet<string>()
  let failure = $state<{ key: string; text: string } | null>(null)
  const wasAsked = (key: string) => askedNow.has(key) || alreadyAsked.includes(key)
  const keyOf = (sub: AvailableSub) => `${matchId}:${sub.profileId}`
  const canAsk = (sub: AvailableSub) => sub.canMessage && !wasAsked(keyOf(sub))
  const CANT_PLAY = 'Can’t play this match'

  const groups = $derived.by(() => {
    const term = query.trim().toLowerCase()
    const checked = shown
      .filter(
        (sub) => !term || [sub.name, sub.riotId].some((name) => name?.toLowerCase().includes(term))
      )
      .map((sub) => ({ sub, fit: match ? fitOf(sub, match, lineup, limits) : null }))
    if (match && limits) checked.sort(byFit)
    // Sorting keeps ties in order, so each group stays best first within these two halves.
    if (match) checked.sort((a, b) => Number(canAsk(b.sub)) - Number(canAsk(a.sub)))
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
      else if (match && wantedRole && sub.roles.includes(wantedRole) && canAsk(sub))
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
        [CANT_PLAY, no],
      ] as const
    ).filter(([, items]) => items.length)
  })
  const rows = $derived(groups.flatMap(([, items]) => items))
  let pickedId = $state('')
  /** Until one is picked, the best fit for whoever is out. */
  const picked = $derived(
    missing ? null : (rows.find((r) => r.sub.profileId === pickedId) ?? rows[0] ?? null)
  )
  /** Who to try after the one shown was asked. */
  const nextUp = $derived(rows.find((r) => canAsk(r.sub) && r.fit?.kind !== 'no')?.sub ?? null)
  const askedText = $derived.by(() => {
    const ids = new Set(
      [...alreadyAsked, ...askedNow]
        .filter((key) => key.startsWith(`${matchId}:`))
        .map((key) => key.slice(matchId.length + 1))
    )
    const names = [...ids].flatMap((id) => subs.find((s) => s.profileId === id)?.name ?? [])
    const gone = ids.size - names.length
    return [names.join(', '), gone && `${gone} no longer listed`].filter(Boolean).join(' and ')
  })
  const preview = $derived(
    match && sender
      ? subRequestText({
          captain: sender.captain,
          team: sender.team,
          opponent: match.opponent,
          when: leagueTime(match.scheduledAt),
          replyTo: `@${sender.discord ?? sender.captain}`,
          matchUrl: `${page.url.origin}/matches/${match.id}`,
          availabilityUrl: `${page.url.origin}${AVAILABILITY_PATH}`,
        })
      : null
  )
  const unratedTeam = $derived(
    lineup.status === 'ready' && lineup.others.some((p) => p.rating === null)
  )

  /** What would help when no available sub fits, whatever the filters are hiding. */
  const noFit = $derived.by(() => {
    if (!match || !limits || lineup.status !== 'ready' || unratedTeam) return null
    const fits = listed({ minRank: '', maxRank: '', role: '' }).map((sub) =>
      fitOf(sub, match, lineup, limits)
    )
    if (fits.some((fit) => fit?.kind === 'yes')) return null
    const busy = fits.filter((fit) => fit?.tag === 'Busy').length
    const over = fits.filter((fit) => fit?.kind === 'no').length - busy
    const unsure = fits.length - busy - over
    return {
      why: [
        over && `${over} ${over === 1 ? 'breaks' : 'break'} a rating limit`,
        busy && `${busy} ${busy === 1 ? 'is' : 'are'} busy`,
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

  // Once someone is out, the captain is choosing, so have the subs either side ready.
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
  const ranksSet = $derived(Number(!!minRank) + Number(!!maxRank))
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
  /** A search or role was for whoever was out before. */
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
    const picks = { match: matchId, out: outId, playing: playingIds.join(',') }
    for (const [key, value] of Object.entries(picks)) {
      if (value) url.searchParams.set(key, value)
      else url.searchParams.delete(key)
    }
    window.history.replaceState(window.history.state, '', url)
  }

  // One form serves every sub, so who was asked comes from what was sent.
  const ask: SubmitFunction = ({ formData }) => {
    const key = `${formData.get('match_id')}:${formData.get('profile_id')}`
    asking = key
    failure = null
    return async ({ result }) => {
      asking = null
      if (result.type === 'success') {
        if (picked && keyOf(picked.sub) === key) pickedId = picked.sub.profileId
        askedNow.add(key)
      } else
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

<section class="finder" aria-label="Find a sub">
  {#if matches.length}
    <div class="fixture">
      {#if match?.opponentLogo}<img src={match.opponentLogo} width="48" height="48" alt="" />{/if}
      <label class="field match">
        Match
        <select bind:value={matchId} onchange={saveLink}>
          {#each matches as m (m.id)}
            <option value={m.id}>vs {m.opponent}, {leagueTime(m.scheduledAt)}</option>
          {/each}
        </select>
      </label>
      {#if minutes !== null}
        <span class="kickoff">{countdown(minutes)}</span>
      {/if}
    </div>
  {:else if teamId}
    <p class="hint">
      Your team has no upcoming match with a time set, so the bot can’t message anyone yet.
    </p>
  {/if}

  {#if askedText}<p class="asked">Asked for this match: {askedText}</p>{/if}

  {#if noFit}
    <section class="no-fit" aria-labelledby="no-fit-title">
      <h2 id="no-fit-title">Nobody listed is a sure fit</h2>
      <p>{noFit.need}</p>
      {#if noFit.why}<p class="dim">{noFit.why}</p>{/if}
    </section>
  {/if}

  {#if match}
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
    {#if !match}{@render browse()}{/if}
    {#if mobile.current && !picked}
      <div class="nobody-listed">{@render nobody()}{@render clear()}</div>
    {/if}
    <div class="columns" class:one={!picked}>
      {#if picked}
        {@const { sub, fit } = picked}
        {@const key = keyOf(sub)}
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
                <li>{sub.team ? `On ${sub.team.name}` : 'No team this season'}</li>
                {#if sub.discord}<li>Discord: {sub.discord}</li>{/if}
              </ul>
            </div>
            {#if match}
              <form method="POST" action="?/ask" use:enhance={ask}>
                <input type="hidden" name="profile_id" value={sub.profileId} />
                <input type="hidden" name="match_id" value={match.id} />
                <input type="hidden" name="out" value={outId} />
                {#each playingIds as id (id)}<input
                    type="hidden"
                    name="playing"
                    value={id}
                  />{/each}
                {#if mobile.current}{@render verdict(sub, fit)}{@render outcome(sub)}{/if}
                <button
                  type="submit"
                  class="primary go"
                  disabled={!canAsk(sub) || asking !== null || started || fit?.kind === 'no'}
                >
                  {wasAsked(key)
                    ? `Asked ${sub.name}`
                    : asking === key
                      ? 'Asking…'
                      : `Ask ${sub.name} to sub`}
                </button>
              </form>
            {/if}
            {#if !mobile.current}{@render outcome(sub)}{/if}
            {#if preview && canAsk(sub) && !started && fit?.kind !== 'no'}
              <details class="preview">
                <summary>Preview the message</summary>
                <blockquote>{preview}</blockquote>
                <p class="dim">The bot sends this on Discord, once per player for each match.</p>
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
      {#if out && outRole && fit.kind !== 'no' && sub.roles.includes(outRole)}
        <span class="why">Plays {outRole}, like {out.name}.</span>
      {/if}
    </p>
  {/if}
{/snippet}

{#snippet outcome(sub: AvailableSub)}
  {@const key = keyOf(sub)}
  {#if failure?.key === key}
    <p class="message bad" role="alert">{failure.text}</p>
  {:else if askedNow.has(key)}
    <p class="message" role="status">
      The bot sent {sub.name} your Discord name. They’ll message you if they can play.
    </p>
  {:else if wasAsked(key)}
    <p class="message dim">Your team already asked {sub.name} about this match.</p>
  {:else if started}
    <p class="message dim">This match should have started, so it’s too late to ask for a sub.</p>
  {:else if match && !sub.canMessage}
    <p class="message dim">No Discord linked, so the bot can’t message them.</p>
  {/if}
  {#if wasAsked(key) && nextUp && !started}
    <button type="button" class="quiet next-up" onclick={() => tryNext(nextUp)}
      >Try {nextUp.name} next</button
    >
  {/if}
{/snippet}

{#snippet nobody()}
  <EmptyState
    size="sm"
    title={!subs.length
      ? 'Nobody is available yet'
      : filtered
        ? 'No matching subs'
        : 'Nobody is available for this match'}
    text={filtered && subs.length
      ? 'Try clearing filters or choosing another match.'
      : 'Ask in Discord for players to add themselves on this page.'}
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
    {#if match}<p class="hint">Listed for this start time · {leagueTime(match.scheduledAt)}</p>{/if}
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
    {#if !match}
      <label class="field">
        Day
        <select bind:value={anyDay}>
          <option value="">Any day</option>
          {#each WEEKDAYS as label, n (n)}<option value={String(n)}>{label}</option>{/each}
        </select>
      </label>
    {/if}
    <details class="more">
      <summary>More filters{ranksSet ? ` (${ranksSet} on)` : ''}</summary>
      <div class="filters">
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
    {#if match && limits}
      <label class="only-fits">
        <input type="checkbox" bind:checked={onlyFits} disabled={!canFilterFits} />
        Only show subs who fit
      </label>
    {/if}
    {@render clear()}
    {#each groups as [title, items] (title)}
      {#if title === CANT_PLAY}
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
      {@const icon = rankIconUrlByKey(rankImageKey(sub.rank))}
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
            <span class="chip-roles">
              {#each sub.roles as name (name)}
                <span><RoleIcon role={name} size={15} />{name}</span>
              {/each}
            </span>
            <span class="chip-tag">
              {#if fit}{fit.tag}{:else}
                {#if icon}<img src={icon} width="19" height="19" alt="" />{/if}
                {rankLabel(sub.rank) ?? 'No rank'}{match ? '' : ` · ${startsLabel(sub)}`}
              {/if}
            </span>
          </span>
          {#if wasAsked(keyOf(sub))}<span class="badge">Asked</span>
          {:else if match && !sub.canMessage}<span class="badge">No Discord</span>{/if}
        </button>
      </li>
    {/each}
  </ul>
{/snippet}
