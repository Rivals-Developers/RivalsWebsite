<script lang="ts">
  import type { PageProps } from './$types'
  import PageContainer from '$lib/components/PageContainer.svelte'
  import { Search, Lock } from 'lucide-svelte'
  import ArchiveBracket from '$lib/components/ArchiveBracket.svelte'
  import StandingsZonesEditor from '$lib/components/StandingsZonesEditor.svelte'
  import { resolve } from '$app/paths'
  import {
    EMPTY_STANDINGS_CONFIG,
    ZONE_TONE_COLORS,
    zoneForTeam,
    zoneRangeLabel,
    type StandingsZone,
  } from '$lib/seasons/standingsZones'

  let { data }: PageProps = $props()

  const rows = $derived(data.rows ?? [])
  // The page is scoped to the running season; between seasons there is none.
  const season = $derived(data.season ?? null)
  const myTeam = $derived(data.myTeam ?? null)
  const seeds = $derived((data.seeds ?? {}) as Record<string, number>)
  const zones = $derived(data.zones ?? EMPTY_STANDINGS_CONFIG)
  const bracket = $derived(data.bracket ?? null)
  const isAdmin = $derived(data.viewer?.isAdmin ?? false)
  const asOf = $derived(data.batch?.as_of_date ?? null)
  /** Set between seasons, when the table is the last finished season's final standings. */
  const archived = $derived(data.archived ?? null)

  /** "Jan 3", read as a calendar day. */
  function formatDay(dateKey: string) {
    return new Date(`${dateKey}T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    })
  }

  let editingZones = $state(false)
  let search = $state('')

  type Row = (typeof rows)[number]
  /** A row that has an entry in the current standings. */
  type RankedRow = Row & { stats: NonNullable<Row['stats']> }

  const q = $derived(search.trim().toLowerCase())

  const allRanked = $derived(rows.filter((r): r is RankedRow => r.stats != null))
  const ranked = $derived(
    q
      ? allRanked.filter((r) =>
          [r.name, r.tag, r.org].filter(Boolean).join(' ').toLowerCase().includes(q)
        )
      : allRanked
  )

  const myRow = $derived(myTeam ? allRanked.find((r) => r.id === myTeam.id) : undefined)
  const myRank = $derived(myRow?.stats.rank ?? null)

  /**
   * The season's groups, each with its own table (ranks restart in each).
   * Teams without a group share an unnamed table after them; a season with no
   * groups is just that one table.
   */
  const seasonGroups = $derived((data.groups ?? []) as string[])
  const tables = $derived.by(() => {
    const names: (string | null)[] = [...seasonGroups, null]
    return names
      .map((name) => ({ name, rows: ranked.filter((r) => r.group === name) }))
      .filter((t) => t.rows.length > 0)
  })

  /**
   * Standings grouped by zone, in zone order: each group gets one small label
   * row instead of a coloured stripe on every row. Teams outside every zone
   * (or a season with no zones) fall into an unlabelled group.
   */
  type Group = {
    zone: StandingsZone | null
    dim: boolean
    rows: (RankedRow & { locked: boolean })[]
  }
  function zoneSections(tableRows: RankedRow[]): Group[] {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local scratch map
    const byZone = new Map<string | null, Group>()
    const lastZone = zones.zones.at(-1)
    // Only an open-ended bottom zone reads as "out"; dimming a lone zone would dim everything.
    const dimId = zones.zones.length > 1 && lastZone?.to == null ? lastZone?.id : undefined
    for (const zone of zones.zones) byZone.set(zone.id, { zone, dim: zone.id === dimId, rows: [] })
    byZone.set(null, { zone: null, dim: false, rows: [] })
    for (const row of tableRows) {
      const placed = zoneForTeam(zones, row.id, row.stats.rank)
      byZone.get(placed.zone?.id ?? null)!.rows.push({ ...row, locked: placed.locked })
    }
    return [...byZone.values()].filter((g) => g.rows.length > 0)
  }

  function ordinal(n: number) {
    const suffix = ['th', 'st', 'nd', 'rd']
    const v = n % 100
    return n + (suffix[(v - 20) % 10] ?? suffix[v] ?? suffix[0])
  }

  const asOfLabel = $derived(
    asOf
      ? new Intl.DateTimeFormat('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(new Date(String(asOf)))
      : null
  )

  const metaLine = $derived(
    [
      asOfLabel ? `Standings as of ${asOfLabel}` : 'Standings',
      allRanked.length ? `${allRanked.length} teams` : null,
      bracket && !archived ? 'Playoffs in progress' : null,
    ]
      .filter(Boolean)
      .join(' · ')
  )

  const playoffNote = $derived.by(() => {
    if (!bracket) return ''
    const total = bracket.slots.length
    const played = bracket.slots.filter((s) => s.winnerId).length
    const teamCount = Object.keys(seeds).length
    return [
      'Double elimination',
      teamCount ? `${teamCount} teams` : null,
      played === total ? 'Complete' : `${played} of ${total} series played`,
    ]
      .filter(Boolean)
      .join(' · ')
  })

  /** Out-of-group series allowed per team in the regular season. */
  const OOG_LIMIT = 3
  const showOog = $derived(Boolean(season?.showOutOfGroup))
  const colCount = $derived(7 + (season?.showPoints ? 1 : 0) + (showOog ? 2 : 0))

  /**
   * Points as shown: whole points only. A top-4 win's extra half stays hidden
   * until a second one makes it a bonus point (1.5 shows 1, 3 shows 3).
   */
  const wholePoints = (p: number) => Math.floor(p + 1e-9)

  /**
   * One dot per out-of-group slot: top-4 wins, wins, losses, then unused.
   * A top-4 win is worth half a point more, so the extra halves count them.
   */
  type Pip = 'top' | 'win' | 'loss' | 'open'
  function oogPips(wins: number, losses: number, points: number): Pip[] {
    const top = Math.max(0, Math.min(wins, Math.round((points - wins) * 2)))
    const pips: Pip[] = [
      ...Array<Pip>(top).fill('top'),
      ...Array<Pip>(wins - top).fill('win'),
      ...Array<Pip>(losses).fill('loss'),
    ]
    while (pips.length < OOG_LIMIT) pips.push('open')
    return pips
  }
  const PIP_TITLE: Record<Pip, string> = {
    top: 'Beat a top 4 team (every second one adds a bonus point)',
    win: 'Win (+1)',
    loss: 'Loss',
    open: 'Not played yet',
  }

  const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0')
</script>

<svelte:head><title>Leaderboard</title></svelte:head>

<PageContainer>
  <div class="page-content py-6" class:page-wide={seasonGroups.length >= 3}>
    <article class="sheet">
      <header class="lb-head">
        <div class="min-w-0">
          {#if season?.name}<div class="lb-eyebrow">
              {season.name}{#if archived}&nbsp;· Final standings{/if}
            </div>{/if}
          <h1 class="lb-title">Leaderboard</h1>
          {#if season}<p class="lb-meta">{metaLine}</p>{/if}
        </div>
        {#if myTeam}
          <a href={resolve(`/teams/${myTeam.id}`)} class="my-team">
            <span class="lb-label">Your team</span>
            {#if myTeam.logo_url}<img src={myTeam.logo_url} alt="" class="my-team-logo" />{/if}
            <span class="my-team-name">{myTeam.name}</span>
            {#if myRank != null}<span class="my-team-rank"
                >{ordinal(myRank)}{#if myRow?.group}&nbsp;· {myRow.group}{/if}</span
              >{/if}
          </a>
        {/if}
      </header>

      {#if !season}
        <!-- Off-season: no standings, no roster, nothing to search. -->
        <div class="lb-empty sheet-section">
          <p class="lb-empty-title">No season in progress</p>
          <p>
            Standings and teams appear here once the next season starts. Past seasons are on the
            <a href={resolve('/events')}>events page</a>.
          </p>
        </div>
      {:else}
        {#if archived}
          <div class="lb-archived">
            <strong>{season.name} is over.</strong>
            {#if archived.nextSeason}
              {archived.nextSeason.startsOn
                ? `${archived.nextSeason.name} starts ${formatDay(archived.nextSeason.startsOn)};`
                : `${archived.nextSeason.name}:`} its standings appear here once teams are set.
            {:else}
              The next season's standings appear here once it starts.
            {/if}
            Past seasons are on the <a href={resolve('/events')}>events page</a>.
          </div>
        {/if}
        <div class="lb-bar">
          <label class="lb-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              bind:value={search}
              placeholder="Search teams"
              aria-label="Search teams"
            />
          </label>
          {#if isAdmin && !editingZones && !archived}
            <button type="button" class="zones-btn" onclick={() => (editingZones = true)}>
              Edit zones
            </button>
          {/if}
        </div>

        {#if isAdmin && editingZones}
          <div class="sheet-section sheet-body">
            <StandingsZonesEditor
              seasonId={season.id}
              config={zones}
              teams={allRanked.map((r) => ({ id: r.id, name: r.name, rank: r.stats.rank ?? null }))}
              onClose={() => (editingZones = false)}
            />
          </div>
        {/if}

        {#if bracket}
          <section class="sheet-section" aria-labelledby="playoffs-title">
            <div class="sheet-head">
              <h2 class="sheet-title" id="playoffs-title">Playoffs</h2>
              <span class="sheet-note">{playoffNote}</span>
            </div>
            <div class="sheet-body">
              <ArchiveBracket
                slots={bracket.slots}
                teams={bracket.teams}
                {seeds}
                matchIds={bracket.matchIds}
                series={bracket.series}
                query={search}
                myTeamId={myTeam?.id ?? null}
              />
            </div>
          </section>
        {/if}

        <section class="sheet-section" aria-labelledby="standings-title">
          <div class="sheet-head">
            <h2 class="sheet-title" id="standings-title">Standings</h2>
            <span class="sheet-note"
              >Regular season · ties: head-to-head, series W–L, map diff, round diff, Buchholz</span
            >
          </div>

          {#if rows.length === 0}
            <p class="lb-empty">Approved teams and their standings will appear here.</p>
          {:else if allRanked.length === 0}
            <p class="lb-empty">No standings yet.</p>
          {:else if ranked.length === 0}
            <p class="lb-empty">No teams match “{search}”.</p>
          {:else}
            <!-- Groups sit side by side (up to three) where they fit, and stack where they don't. -->
            <div class="group-area">
              <div class="group-grid" data-cols={Math.min(tables.length, 3)}>
                {#each tables as table (table.name ?? 'none')}
                  <div class="group-block">
                    {#if seasonGroups.length}
                      <h3 class="group-title">{table.name ?? 'No group'}</h3>
                    {/if}
                    <div class="table-wrap">
                      <table class="standings">
                        <thead>
                          {#if showOog}
                            <!-- Two span rows: a narrow table hides Maps and Rounds, so its
                           differential span covers two columns instead of four. -->
                            <tr class="head-spans head-spans-full">
                              <th colspan={season.showPoints ? 3 : 2}></th>
                              <th class="span sep">In group</th>
                              <th colspan="2" class="span sep">Out of group</th>
                              <th colspan="4" class="span sep">Differential · in group</th>
                            </tr>
                            <tr class="head-spans head-spans-compact">
                              <th colspan={season.showPoints ? 3 : 2}></th>
                              <th class="span sep">In group</th>
                              <th colspan="2" class="span sep">Out of group</th>
                              <th colspan="2" class="span sep">Diff · in group</th>
                            </tr>
                          {/if}
                          <tr>
                            <th class="col-rank">#</th>
                            <th class="col-team">Team</th>
                            {#if season.showPoints}<th
                                class="col-num"
                                title="Points: 1 per win; every 2 out-of-group wins over top 4 teams add a bonus point"
                                >Pts</th
                              >{/if}
                            <th class="col-num sep" title="Series won–lost, in group">W–L</th>
                            {#if showOog}
                              <th
                                class="col-num sep col-oog"
                                title="Out-of-group series won–lost (max 3)"
                                ><span class="lbl-wide">W–L</span><span class="lbl-narrow">OOG</span
                                ></th
                              >
                              <th class="col-num col-oog-pts" title="Points from out-of-group wins"
                                >Pts</th
                              >
                            {/if}
                            <th class="col-num sep col-maps" title="Maps won–lost">Maps</th>
                            <th class="col-num" title="Map differential">MD</th>
                            <th class="col-num col-rounds" title="Rounds won–lost">Rounds</th>
                            <th class="col-num" title="Round differential">RD</th>
                          </tr>
                        </thead>
                        {#each zoneSections(table.rows) as group (group.zone?.id ?? 'none')}
                          <tbody
                            class:dim={group.dim}
                            style={group.zone
                              ? `--zone-color: ${ZONE_TONE_COLORS[group.zone.tone]};`
                              : undefined}
                          >
                            {#if group.zone}
                              <tr class="zone-row">
                                <td colspan={colCount}>
                                  <span class="zone-label">
                                    <span class="zone-dot"></span>
                                    {group.zone.label}
                                    <span class="zone-range">{zoneRangeLabel(group.zone)}</span>
                                  </span>
                                </td>
                              </tr>
                            {/if}
                            {#each group.rows as row (row.id)}
                              <tr class:row-mine={myTeam?.id === row.id}>
                                <!-- No rank until the season's first import. -->
                                <td class="col-rank" class:zoned={group.zone != null}>
                                  {row.stats.rank ?? '—'}
                                </td>
                                <td class="col-team">
                                  <a href={resolve(`/teams/${row.id}`)} class="team-cell">
                                    {#if row.logo_url}
                                      <img src={row.logo_url} alt="" class="team-logo" />
                                    {:else}
                                      <span class="team-logo team-logo-blank"></span>
                                    {/if}
                                    <span class="team-name">{row.name}</span>
                                    {#if row.tag}
                                      <span class="team-tag">{String(row.tag).toUpperCase()}</span>
                                    {/if}
                                    {#if row.locked}
                                      <span
                                        class="team-locked"
                                        title="Locked in: decided regardless of rank"
                                      >
                                        <Lock size={10} aria-hidden="true" /> Locked
                                      </span>
                                    {/if}
                                  </a>
                                </td>
                                {#if season.showPoints}
                                  <td class="col-num col-points">{wholePoints(row.stats.points)}</td
                                  >
                                {/if}
                                <td
                                  class="col-num sep"
                                  title="{row.stats.series_played} played in group"
                                >
                                  {row.stats.series_wins}–{row.stats.series_losses}
                                </td>
                                {#if showOog}
                                  {@const ow = row.stats.oog_wins ?? 0}
                                  {@const ol = row.stats.oog_losses ?? 0}
                                  {@const op = row.stats.oog_points ?? 0}
                                  <td class="col-num sep col-oog">
                                    <span class="oog-cell">
                                      <span class="oog-record">{ow + ol ? `${ow}–${ol}` : '–'}</span
                                      >
                                      <span class="pips">
                                        {#each oogPips(ow, ol, op) as pip, i (i)}
                                          <span class="pip pip-{pip}" title={PIP_TITLE[pip]}></span>
                                        {/each}
                                      </span>
                                    </span>
                                  </td>
                                  <td class="col-num col-oog-pts muted">
                                    {op ? `+${wholePoints(op)}` : '–'}
                                  </td>
                                {/if}
                                <td
                                  class="col-num sep col-maps muted"
                                  title="{row.stats.maps_played} played"
                                >
                                  {row.stats.map_wins}–{row.stats.map_losses}
                                </td>
                                <td
                                  class="col-num"
                                  class:rd-pos={row.stats.map_wins > row.stats.map_losses}
                                  class:rd-neg={row.stats.map_wins < row.stats.map_losses}
                                >
                                  {signed(row.stats.map_wins - row.stats.map_losses)}
                                </td>
                                <td class="col-num col-rounds muted">
                                  {row.stats.round_wins == null
                                    ? '–'
                                    : `${row.stats.round_wins}–${row.stats.round_losses}`}
                                </td>
                                <td
                                  class="col-num"
                                  class:rd-pos={row.stats.round_diff > 0}
                                  class:rd-neg={row.stats.round_diff < 0}
                                >
                                  {signed(row.stats.round_diff)}
                                </td>
                              </tr>
                            {/each}
                          </tbody>
                        {/each}
                      </table>
                    </div>
                  </div>
                {/each}
              </div>
              {#if showOog}
                <!-- Inside .group-area so three-across can drop the dot key with the dots. -->
                <p class="oog-legend">
                  <span class="legend-pip"
                    ><span class="pip pip-top"></span>Beat a top 4 team (+1; every 2 add a bonus
                    point)</span
                  >
                  <span class="legend-pip"
                    ><span class="pip pip-win"></span>Out-of-group win (+1)</span
                  >
                  <span class="legend-pip"><span class="pip pip-loss"></span>Loss</span>
                  <span class="legend-pip"
                    ><span class="pip pip-open"></span>Not played (max 3)</span
                  >
                  <span class="legend-oog">OOG: out-of-group series won–lost (max 3).</span>
                  <span>Out-of-group games count for points and their own W–L only.</span>
                </p>
              {/if}
            </div>
          {/if}
        </section>
      {/if}
    </article>
  </div>
</PageContainer>

<style src="./page.css"></style>
