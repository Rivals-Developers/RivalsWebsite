<script lang="ts">
  import { untrack } from 'svelte'

  import { page } from '$app/state'
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import { Search, Lock, ListOrdered } from '@lucide/svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import ArchiveBracket from '#lib/components/ArchiveBracket.svelte'
  import StageBracket from '#lib/components/StageBracket.svelte'
  import StageSwitch, {
    TAB_LABELS,
    type LeaderboardTabKey,
  } from '#lib/components/StageSwitch.svelte'
  import { resolve } from '$app/paths'
  import { chosenStage, type StageTabKey } from '#lib/seasons/stage-brackets.ts'
  import {
    EMPTY_STANDINGS_CONFIG,
    ZONE_TONE_COLORS,
    zoneForTeam,
    zoneRangeLabel,
    type StandingsZone,
  } from '#lib/seasons/standingsZones.ts'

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
  /** Set before the season's teams are in: its groups are drawn with empty slots. */
  const upcoming = $derived(data.upcoming ?? null)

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
    if (upcoming) return seasonGroups.map((name) => ({ name, rows: [] as RankedRow[] }))
    const names: (string | null)[] = [...seasonGroups, null]
    return names
      .map((name) => ({ name, rows: ranked.filter((r) => r.group === name) }))
      .filter((t) => t.rows.length > 0)
  })
  // Most tables per row: four groups sit 2x2 rather than wrapping as 3 + 1.
  const maxCols = $derived(seasonGroups.length === 4 ? 2 : 3)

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
    upcoming
      ? [
          upcoming.startsOn ? `Starts ${formatDay(upcoming.startsOn)}` : 'Starting soon',
          `${seasonGroups.length} groups`,
          'Teams to be announced',
        ].join(' · ')
      : [
          asOfLabel ? `Standings as of ${asOfLabel}` : 'Standings',
          allRanked.length ? `${allRanked.length} teams` : null,
          data.currentStage === 'playoffs' && !archived ? 'Playoffs in progress' : null,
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

  const stageBrackets = $derived(data.stageBrackets ?? [])
  const stageKeys = $derived<StageTabKey[]>([
    ...stageBrackets.map((s) => s.key),
    ...(bracket ? (['playoffs'] as const) : []),
  ])
  // `?stage=` picks the bracket; otherwise the one being played now.
  let stageChoice = $state<string | null>(untrack(() => page.url.searchParams.get('stage')))
  // Once playoffs are live the group standings move into a tab of their own; until then they
  // stay in view below the bracket.
  const standingsTab = $derived(bracket != null && data.currentStage === 'playoffs')
  const tabKeys = $derived<LeaderboardTabKey[]>([
    ...(standingsTab ? (['regular'] as const) : []),
    ...stageKeys,
  ])
  const activeStage = $derived<LeaderboardTabKey | null>(
    standingsTab && stageChoice === 'regular'
      ? 'regular'
      : chosenStage(stageChoice, stageKeys, data.currentStage ?? null)
  )
  const standingsNote = 'Ties: head-to-head, series W–L, map diff, round diff, Buchholz'
  const activeStageBracket = $derived(stageBrackets.find((s) => s.key === activeStage) ?? null)
  const teamsById = $derived(Object.fromEntries(rows.map((r) => [r.id, r])))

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

  /** The running season's top five players over the past week, by ACS. */
  const weekly = $derived(data.weeklyPerformers ?? null)
  // The league week (Monday to Monday, as the standings post), updating as matches come in.
  const weeklyNote = $derived(
    weekly
      ? `Week of ${weekly.weekOf} · ranked by ACS`
      : 'Updated once matches are played · ranked by ACS'
  )
  const fixed = (n: number | null, digits = 0) => (n == null ? '–' : n.toFixed(digits))
</script>

<svelte:head><title>Leaderboard</title></svelte:head>

<PageContainer>
  <div class={['page-content py-6', { 'page-wide': seasonGroups.length >= 3 && maxCols === 3 }]}>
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
          <a href={resolve(`teams/${myTeam.id}`)} class="my-team">
            <span class="lb-label">Your team</span>
            {#if myTeam.logo_url}<img src={myTeam.logo_url} alt="" class="my-team-logo" />{/if}
            <span class="my-team-name">{myTeam.name}</span>
            {#if myRank != null}<span class="my-team-rank">
                {ordinal(myRank)}{#if myRow?.group}&nbsp;· {myRow.group}{/if}
              </span>{/if}
          </a>
        {/if}
      </header>

      {#if !season}
        <!-- Off-season: no standings, no roster, nothing to search. -->
        <div class="lb-empty sheet-section">
          <EmptyState icon={ListOrdered} title="No season in progress" mark="Standings">
            <p>
              Standings and teams appear here once the next season starts. Past seasons are on the
              <a href={resolve('/events')}>events page</a>.
            </p>
          </EmptyState>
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

        {#if !upcoming}<div class="lb-bar">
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
          </div>{/if}

        {#if isAdmin && editingZones}
          <div class="sheet-section sheet-body">
            <!-- Admin only, so it loads when opened. -->
            {#await import('#lib/components/StandingsZonesEditor.svelte') then { default: StandingsZonesEditor }}
              <StandingsZonesEditor
                seasonId={season.id}
                config={zones}
                teams={allRanked.map((r) => ({
                  id: r.id,
                  name: r.name,
                  rank: r.stats.rank ?? null,
                }))}
                onClose={() => (editingZones = false)}
              />
            {:catch}
              <p>Couldn't load the editor. Refresh the page to try again.</p>
            {/await}
          </div>
        {/if}

        {#if activeStage}
          <section class="sheet-section" aria-labelledby="stage-title">
            <div class="sheet-head">
              <h2 class="sheet-title" id="stage-title">{TAB_LABELS[activeStage]}</h2>
              <span class="sheet-note">
                {activeStage === 'regular'
                  ? standingsNote
                  : (activeStageBracket?.note ?? playoffNote)}
              </span>
            </div>
            <div class="sheet-body">
              <StageSwitch
                stages={tabKeys}
                active={activeStage}
                onSelect={(stage) => (stageChoice = stage)}
              />
              {#if activeStageBracket}
                <StageBracket
                  stage={activeStageBracket}
                  teams={teamsById}
                  query={search}
                  myTeamId={myTeam?.id ?? null}
                />
              {:else if bracket && activeStage === 'playoffs'}
                <ArchiveBracket
                  slots={bracket.slots}
                  teams={bracket.teams}
                  {seeds}
                  matchIds={bracket.matchIds}
                  series={bracket.series}
                  query={search}
                  myTeamId={myTeam?.id ?? null}
                />
              {/if}
            </div>
          </section>
        {/if}

        {#if !standingsTab || activeStage === 'regular'}
          <section
            class={{ 'sheet-section': !standingsTab }}
            aria-labelledby={standingsTab ? 'stage-title' : 'standings-title'}
          >
            <!-- In its own tab, the title and note above the tabs are this section's. -->
            {#if !standingsTab}
              <div class="sheet-head">
                <h2 class="sheet-title" id="standings-title">Standings</h2>
                <span class="sheet-note">Regular season · {standingsNote}</span>
              </div>
            {/if}

            {#if upcoming}
              <!-- Empty slots in the season's format until its teams are in. -->
            {:else if rows.length === 0}
              <div class="lb-empty">
                <EmptyState
                  size="sm"
                  title="No teams yet"
                  text="Teams and their standings show up here once they're approved."
                />
              </div>
            {:else if allRanked.length === 0}
              <div class="lb-empty">
                <EmptyState
                  size="sm"
                  title="No standings yet"
                  text="Standings fill in once the first matches are played."
                />
              </div>
            {:else if ranked.length === 0}
              <div class="lb-empty">
                <EmptyState size="sm" title="No teams match “{search}”">
                  {#snippet actions()}
                    <button type="button" onclick={() => (search = '')}>Clear search</button>
                  {/snippet}
                </EmptyState>
              </div>
            {/if}
            {#if upcoming || ranked.length > 0}
              <!-- Groups sit side by side (up to three, or 2x2 for four) where they fit, and stack where they don't. -->
              <div class="group-area">
                <div class="group-grid" data-cols={Math.min(tables.length, maxCols)}>
                  {#each tables as table (table.name ?? 'none')}
                    <div class="group-block">
                      {#if seasonGroups.length}
                        <!-- With column-group labels the name sits in their row instead;
                           this copy shows only where those labels are hidden. -->
                        <h3 class={['group-title', { 'has-spans': showOog }]}>
                          {table.name ?? 'No group'}
                        </h3>
                      {/if}
                      <div class="table-wrap">
                        <table class="standings">
                          <thead>
                            {#if showOog}
                              <!-- Two span rows: a narrow table hides Maps and Rounds, so its
                           differential span covers two columns instead of four. -->
                              <tr class="head-spans head-spans-full">
                                <th colspan={season.showPoints ? 3 : 2} class="group-th">
                                  {#if seasonGroups.length}{table.name ?? 'No group'}{/if}
                                </th>
                                <th class="span sep">In group</th>
                                <th colspan="2" class="span sep">Out of group</th>
                                <th colspan="4" class="span sep">Differential · in group</th>
                              </tr>
                              <tr class="head-spans head-spans-compact">
                                <th colspan={season.showPoints ? 3 : 2} class="group-th">
                                  {#if seasonGroups.length}{table.name ?? 'No group'}{/if}
                                </th>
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
                                >
                                  Pts
                                </th>{/if}
                              <th class="col-num sep" title="Series won–lost, in group">W–L</th>
                              {#if showOog}
                                <th
                                  class="col-num sep col-oog"
                                  title="Out-of-group series won–lost (max 3)"
                                >
                                  <span class="lbl-wide">W–L</span><span class="lbl-narrow">
                                    OOG
                                  </span>
                                </th>
                                <th
                                  class="col-num col-oog-pts"
                                  title="Points from out-of-group wins"
                                >
                                  Pts
                                </th>
                              {/if}
                              <th class="col-num sep col-maps" title="Maps won–lost">Maps</th>
                              <th class="col-num" title="Map differential">MD</th>
                              <th class="col-num col-rounds" title="Rounds won–lost">Rounds</th>
                              <th class="col-num" title="Round differential">RD</th>
                            </tr>
                          </thead>
                          {#if upcoming}
                            <tbody class="placeholder-body">
                              {#each Array.from({ length: upcoming.slotsPerGroup }, (_, i) => i + 1) as slot (slot)}
                                <tr>
                                  <td class="col-rank">{slot}</td>
                                  <td class="col-team">
                                    <span class="team-cell">
                                      <span class="team-logo team-logo-blank"></span>
                                      <span class="team-name">TBD</span>
                                    </span>
                                  </td>
                                  {#if season.showPoints}<td class="col-num muted">–</td>{/if}
                                  <td class="col-num sep muted">–</td>
                                  {#if showOog}
                                    <td class="col-num sep col-oog muted">–</td>
                                    <td class="col-num col-oog-pts muted">–</td>
                                  {/if}
                                  <td class="col-num sep col-maps muted">–</td>
                                  <td class="col-num muted">–</td>
                                  <td class="col-num col-rounds muted">–</td>
                                  <td class="col-num muted">–</td>
                                </tr>
                              {/each}
                            </tbody>
                          {/if}
                          {#each zoneSections(table.rows) as group (group.zone?.id ?? 'none')}
                            <tbody
                              class={{ dim: group.dim }}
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
                                <tr class={{ 'row-mine': myTeam?.id === row.id }}>
                                  <!-- No rank until the season's first import. -->
                                  <td class="col-rank">
                                    {row.stats.rank ?? '—'}
                                  </td>
                                  <td class="col-team">
                                    <a href={resolve(`teams/${row.id}`)} class="team-cell">
                                      {#if row.logo_url}
                                        <img src={row.logo_url} alt="" class="team-logo" />
                                      {:else}
                                        <span class="team-logo team-logo-blank"></span>
                                      {/if}
                                      <span class="team-name">{row.name}</span>
                                      {#if row.tag}
                                        <span class="team-tag">
                                          {String(row.tag).toUpperCase()}
                                        </span>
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
                                    <td class="col-num col-points">
                                      {wholePoints(row.stats.points)}
                                    </td>
                                  {/if}
                                  <td
                                    class="col-num sep"
                                    title="{row.stats.series_played} played in group"
                                  >
                                    {row.stats.series_wins}–{row.stats.series_losses}
                                  </td>
                                  {#if showOog}
                                    {const ow = $derived(row.stats.oog_wins ?? 0)}
                                    {const ol = $derived(row.stats.oog_losses ?? 0)}
                                    {const op = $derived(row.stats.oog_points ?? 0)}
                                    <td class="col-num sep col-oog">
                                      <span class="oog-cell">
                                        <span class="oog-record">
                                          {ow + ol ? `${ow}–${ol}` : '–'}
                                        </span>
                                        <span class="pips">
                                          {#each oogPips(ow, ol, op) as pip, i (i)}
                                            <span class="pip pip-{pip}" title={PIP_TITLE[pip]}
                                            ></span>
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
                                    class={[
                                      'col-num',
                                      {
                                        'rd-pos': row.stats.map_wins > row.stats.map_losses,
                                        'rd-neg': row.stats.map_wins < row.stats.map_losses,
                                      },
                                    ]}
                                  >
                                    {signed(row.stats.map_wins - row.stats.map_losses)}
                                  </td>
                                  <td class="col-num col-rounds muted">
                                    {row.stats.round_wins == null
                                      ? '–'
                                      : `${row.stats.round_wins}–${row.stats.round_losses}`}
                                  </td>
                                  <td
                                    class={[
                                      'col-num',
                                      {
                                        'rd-pos': row.stats.round_diff > 0,
                                        'rd-neg': row.stats.round_diff < 0,
                                      },
                                    ]}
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
                    <span class="legend-pip">
                      <span class="pip pip-top"></span>Beat a top 4 team (+1; every 2 add a bonus
                      point)
                    </span>
                    <span class="legend-pip">
                      <span class="pip pip-win"></span>Out-of-group win (+1)
                    </span>
                    <span class="legend-pip"><span class="pip pip-loss"></span>Loss</span>
                    <span class="legend-pip">
                      <span class="pip pip-open"></span>Not played (max 3)
                    </span>
                    <span class="legend-oog">OOG: out-of-group series won–lost (max 3).</span>
                    <span>Out-of-group games count for points and their own W–L only.</span>
                  </p>
                {/if}
              </div>
            {/if}
          </section>
        {/if}

        <!-- Shown before the first match too, with empty rows; not on a finished season's table. -->
        {#if !archived}
          <section class="sheet-section" aria-labelledby="performers-title">
            <div class="sheet-head">
              <h2 class="sheet-title" id="performers-title">Top performers</h2>
              <span class="sheet-note">{weeklyNote}</span>
            </div>
            <div class="table-wrap performers-block">
              <table class="standings performers">
                <thead>
                  <tr>
                    <th class="col-rank">#</th>
                    <th class="col-team">Player</th>
                    <th class="col-pteam">Team</th>
                    <th class="col-map sep col-maps">Map</th>
                    <th class="col-num sep" title="Average combat score">ACS</th>
                    <th class="col-num" title="Kills / deaths / assists">K/D/A</th>
                    <th class="col-num" title="Average damage per round">ADR</th>
                    <th class="col-num col-rounds" title="Kill, assist, survive or trade">KAST</th>
                    <th class="col-num col-rounds" title="First kills">FK</th>
                  </tr>
                </thead>
                {#if !weekly?.players.length}
                  <tbody class="placeholder-body">
                    {#each [1, 2, 3, 4, 5] as slot (slot)}
                      <tr>
                        <td class="col-rank">{slot}</td>
                        <td class="col-team">
                          <span class="team-cell">
                            <span class="player-avatar team-logo-blank"></span>
                            <span class="team-name">TBD</span>
                          </span>
                        </td>
                        <td class="col-pteam">
                          <span class="team-cell">
                            <span class="team-logo team-logo-blank"></span>
                          </span>
                        </td>
                        <td class="col-map sep col-maps muted">–</td>
                        <td class="col-num sep muted">–</td>
                        <td class="col-num muted">–</td>
                        <td class="col-num muted">–</td>
                        <td class="col-num col-rounds muted">–</td>
                        <td class="col-num col-rounds muted">–</td>
                      </tr>
                    {/each}
                  </tbody>
                {/if}
                <tbody>
                  {#each weekly?.players ?? [] as player, i (player.key)}
                    <tr class={{ 'row-mine': myTeam != null && player.team?.id === myTeam.id }}>
                      <td class="col-rank">{i + 1}</td>
                      <td class="col-team">
                        <svelte:element
                          this={player.profileId ? 'a' : 'span'}
                          href={player.profileId
                            ? resolve(`players/${player.profileId}`)
                            : undefined}
                          class="team-cell"
                        >
                          {#if player.avatarUrl}
                            <img src={player.avatarUrl} alt="" class="player-avatar" />
                          {:else}
                            <span class="player-avatar team-logo-blank"></span>
                          {/if}
                          <span class="team-name">{player.name}</span>
                        </svelte:element>
                      </td>
                      <td class="col-pteam">
                        {#if player.team}
                          <a
                            href={resolve(`teams/${player.team.id}`)}
                            class="team-cell"
                            title={player.team.name}
                          >
                            {#if player.team.logo_url}
                              <img src={player.team.logo_url} alt="" class="team-logo" />
                            {:else}
                              <span class="team-logo team-logo-blank"></span>
                            {/if}
                            <span class="team-tag">
                              {player.team.tag
                                ? String(player.team.tag).toUpperCase()
                                : player.team.name}
                            </span>
                          </a>
                        {:else}
                          <span class="muted">–</span>
                        {/if}
                      </td>
                      <td class="col-map sep col-maps">
                        <a href={resolve(`matches/${player.matchId}`)} class="map-link">
                          {player.mapName ?? 'Map'}
                        </a>
                      </td>
                      <td class="col-num sep col-points">{fixed(player.acs)}</td>
                      <td class="col-num">{player.kills}/{player.deaths}/{player.assists}</td>
                      <td class="col-num">{fixed(player.adr)}</td>
                      <td class="col-num col-rounds muted">
                        {player.kast == null ? '–' : `${fixed(player.kast)}%`}
                      </td>
                      <td class="col-num col-rounds muted">{player.fk}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          </section>
        {/if}
      {/if}
    </article>
  </div>
</PageContainer>

<style src="./page.css"></style>
