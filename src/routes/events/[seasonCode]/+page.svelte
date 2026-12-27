<script lang="ts">
  import { untrack } from 'svelte'
  import { page } from '$app/state'
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import ArchiveBracket from '#lib/components/ArchiveBracket.svelte'
  import CommentThread from '#lib/components/CommentThread.svelte'
  import TeamSeed from '#lib/components/TeamSeed.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import {
    ArrowLeft,
    BookOpen,
    Calculator,
    ChevronRight,
    ClipboardList,
    HelpCircle,
  } from '@lucide/svelte'
  import { resolve } from '$app/paths'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import { formatMatchTime } from '#lib/format/match-time.ts'
  import { SEASON_STAGE_KEYS, SEASON_STAGE_LABELS } from '#lib/seasons/schedule.ts'

  let { data }: PageProps = $props()

  const season = $derived(data.season)
  const teams = $derived(data.teams ?? [])
  const matches = $derived(data.matches ?? [])
  const leaderboard = $derived(data.leaderboard ?? [])
  const bracket = $derived(data.bracket)
  const mapPool = $derived(season.map_pool ?? [])

  /** Dates, joining steps and the cap, for a Rivals season that hasn't finished. */
  const guide = $derived(data.guide ?? null)
  const rulebookOpen = $derived(data.rulebookPublished ?? false)
  const faqOpen = $derived(data.faqPublished ?? false)

  /** The schedule's stages that have dates, in order. */
  const guideStages = $derived(
    guide
      ? SEASON_STAGE_KEYS.map((key) => ({
          label: SEASON_STAGE_LABELS[key],
          ...guide.schedule.stages[key],
        })).filter((s) => s.startsOn || s.endsOn)
      : []
  )

  // Presentation profile: which sections show + outbound links. Defaults to
  // everything on, so rivals events are unaffected.
  const sections = $derived(data.profile.sections)
  const externalLinks = $derived(data.profile.links ?? [])

  type TabId = 'overview' | 'bracket' | 'standings' | 'matches' | 'teams' | 'maps'
  // `?tab=teams` opens a tab directly; team pages link back that way.
  let requestedTab = $state(untrack(() => page.url.searchParams.get('tab')))

  const showBracket = $derived(sections.bracket && bracket.slots.length > 0)
  // A season whose playoffs the bracket cannot draw shows its final places instead.
  const showPlacements = $derived(
    sections.bracket && !showBracket && (bracket.placements?.length ?? 0) > 0
  )
  const showStandings = $derived(sections.standings && leaderboard.length > 0)
  const showMatches = $derived(sections.matches && matches.length > 0)
  const showTeams = $derived(sections.teams && teams.length > 0)
  const showMaps = $derived(sections.mapPool && mapPool.length > 0)

  const tabs = $derived.by(() => {
    const items: Array<{ id: TabId; label: string; count?: number }> = [
      { id: 'overview', label: 'Overview' },
    ]
    if (showBracket) items.push({ id: 'bracket', label: 'Bracket' })
    if (showPlacements) items.push({ id: 'bracket', label: 'Playoffs' })
    if (showStandings) items.push({ id: 'standings', label: 'Standings' })
    if (showMatches) items.push({ id: 'matches', label: 'Matches', count: matches.length })
    if (showTeams) items.push({ id: 'teams', label: 'Teams', count: teams.length })
    if (showMaps) items.push({ id: 'maps', label: 'Map Pool' })
    return items
  })
  /** Overview when the URL names a tab this event doesn't have. */
  const activeTab = $derived<TabId>(tabs.find((t) => t.id === requestedTab)?.id ?? 'overview')

  function showTab(tab: TabId) {
    requestedTab = tab
    // Keep the choice in the URL, so Back from a team or match returns to it.
    const url = new URL(window.location.href)
    if (tab === 'overview') url.searchParams.delete('tab')
    else url.searchParams.set('tab', tab)
    window.history.replaceState(window.history.state, '', url)
  }

  function placeLabel(n: number) {
    const tens = n % 100
    if (tens >= 11 && tens <= 13) return `${n}th`
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
  }

  function formatRange(startsOn: string | null, endsOn: string | null) {
    if (!startsOn && !endsOn) return 'Dates TBD'
    // Calendar days, read and shown as UTC so no time zone can shift them a day.
    const fmt = (d: string) =>
      new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      })
    if (startsOn && endsOn) return `${fmt(startsOn)} – ${fmt(endsOn)}`
    return startsOn ? `From ${fmt(startsOn)}` : `Until ${fmt(endsOn!)}`
  }

  function formatDate(value: string | null) {
    if (!value) return 'TBD'
    return new Date(value).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
  }

  // Teams that folded mid-event stay listed but are set apart, and sink to the
  // end of the teams list so the active field reads first.
  const disbandedIds = $derived(
    new Set(teams.filter((t: any) => t.disbanded).map((t: any) => t.id))
  )
  const sortedTeams = $derived(
    [...teams].sort((a: any, b: any) => Number(a.disbanded) - Number(b.disbanded))
  )
  const isDisbanded = (id: string | null | undefined) => Boolean(id) && disbandedIds.has(id!)

  const completedCount = $derived(matches.filter((m: any) => m.status === 'completed').length)

  const hasPodium = $derived(
    Boolean(season.winner || season.runner_up || season.third_place || season.mvp)
  )
</script>

<svelte:head><title>{season.name}</title></svelte:head>

<PageContainer>
  <div class="page-content py-6">
    <div class="sheet">
      <!-- Header: identity, summary, counts, podium and the tab bar as one block. -->
      <header class="event-head">
        <a href={resolve('/events')} class="back-link">
          <ArrowLeft size={14} />
          All events
        </a>

        <div class="title-row">
          {#if season.logo_url}
            <img src={season.logo_url} alt="{season.name} logo" class="season-logo" />
          {/if}
          <div class="title-main">
            <h1 class="season-name">{season.name}</h1>
            <p class="season-dates">{formatRange(season.starts_on, season.ends_on)}</p>
          </div>
          {#if externalLinks.length > 0}
            <nav class="event-links" aria-label="Event links">
              {#each externalLinks as link (link.url)}
                <!-- Off-site links (rulebook / signup / FAQ) live elsewhere for
                     non-rivals events, so open in a new tab. -->
                <a href={link.url} class="event-link" target="_blank" rel="noopener noreferrer">
                  {link.label}
                </a>
              {/each}
            </nav>
          {/if}
        </div>

        {#if season.summary}
          <p class="summary">{season.summary}</p>
        {/if}

        {#if teams.length > 0 || matches.length > 0}
          <div class="counts">
            <span><b>{teams.length}</b> {teams.length === 1 ? 'team' : 'teams'}</span>
            <span><b>{matches.length}</b> {matches.length === 1 ? 'match' : 'matches'}</span>
            <span><b>{completedCount}</b> played</span>
            {#if bracket.teamCount > 0}
              <span>
                <b>{bracket.teamCount}</b>
                {bracket.teamCount === 1 ? 'playoff team' : 'playoff teams'}
              </span>
            {/if}
          </div>
        {/if}

        {#if hasPodium}
          <div class="podium">
            {#if season.winner}
              <a href={resolve(`teams/${season.winner.id}`)} class="podium-cell">
                <div class="podium-label podium-gold">Champion</div>
                <div class="podium-value">
                  {#if season.winner.logo_url}
                    <img src={season.winner.logo_url} alt="" class="podium-logo" />
                  {/if}
                  <span class="podium-name">{season.winner.name}</span>
                </div>
              </a>
            {/if}
            {#if season.runner_up}
              <a href={resolve(`teams/${season.runner_up.id}`)} class="podium-cell">
                <div class="podium-label podium-silver">Runner-up</div>
                <div class="podium-value">
                  {#if season.runner_up.logo_url}
                    <img src={season.runner_up.logo_url} alt="" class="podium-logo" />
                  {/if}
                  <span class="podium-name">{season.runner_up.name}</span>
                </div>
              </a>
            {/if}
            {#if season.third_place}
              <a href={resolve(`teams/${season.third_place.id}`)} class="podium-cell">
                <div class="podium-label podium-bronze">3rd place</div>
                <div class="podium-value">
                  {#if season.third_place.logo_url}
                    <img src={season.third_place.logo_url} alt="" class="podium-logo" />
                  {/if}
                  <span class="podium-name">{season.third_place.name}</span>
                </div>
              </a>
            {/if}
            {#if season.mvp?.id}
              <a href={resolve(`players/${season.mvp.id}`)} class="podium-cell">
                <div class="podium-label podium-mvp">MVP</div>
                <div class="podium-value"><span class="podium-name">{season.mvp.name}</span></div>
              </a>
            {:else if season.mvp}
              <div class="podium-cell">
                <div class="podium-label podium-mvp">MVP</div>
                <div class="podium-value"><span class="podium-name">{season.mvp.name}</span></div>
              </div>
            {/if}
          </div>
        {/if}

        {#if tabs.length > 1}
          <div class="tab-bar" role="tablist" aria-label="Event sections">
            {#each tabs as tab (tab.id)}
              <button
                type="button"
                role="tab"
                class={['tab-item', { 'tab-active': activeTab === tab.id }]}
                aria-selected={activeTab === tab.id}
                onclick={() => showTab(tab.id)}
              >
                {tab.label}
                {#if tab.count != null}<span class="tab-count">{tab.count}</span>{/if}
              </button>
            {/each}
          </div>
        {/if}
      </header>

      {#if activeTab === 'overview'}
        <!-- Overview is the whole season on one sheet; the other tabs are
             focused views of the same sections. -->
        {#if guide}
          <details class="sheet-section guide">
            <summary class="sheet-head guide-summary">
              <ChevronRight size={16} class="guide-chevron" />
              <h2 class="sheet-title">Season guide</h2>
              {#if guide.approvedPlayers > 0}
                <span class="sheet-note head-note"
                  >{guide.approvedPlayers} approved {guide.approvedPlayers === 1
                    ? 'player'
                    : 'players'}</span
                >
              {/if}
            </summary>
            <div class="sheet-body guide-grid">
              <div class="guide-card">
                <h3 class="guide-card-title">Key dates</h3>
                <dl class="guide-dates">
                  {#if guide.signupsOpen}
                    <div>
                      <dt>Signups</dt>
                      <dd><a href={resolve('/signup')}>Open now</a></dd>
                    </div>
                  {/if}
                  {#if guide.calculatorOpensAt}
                    <div>
                      <dt>Team calculator opens, ratings released</dt>
                      <dd>
                        {#if guide.calculatorOpen}
                          <a href={resolve('/team-balance')}>Open now</a>
                        {:else}
                          {formatMatchTime(guide.calculatorOpensAt)}
                        {/if}
                      </dd>
                    </div>
                  {/if}
                  {#each guideStages as stage (stage.label)}
                    <div>
                      <dt>{stage.label}</dt>
                      <dd>{formatRange(stage.startsOn, stage.endsOn)}</dd>
                    </div>
                  {/each}
                  <div>
                    <dt>Season</dt>
                    <dd>{formatRange(season.starts_on, season.ends_on)}</dd>
                  </div>
                </dl>
              </div>

              <div class="guide-card">
                <h3 class="guide-card-title">New to Rivals?</h3>
                <ol class="guide-steps">
                  <li>
                    Join the <a
                      href="https://discord.gg/JpTYg2662C"
                      target="_blank"
                      rel="noopener noreferrer">Rivals Discord</a
                    >. Every player needs to be in it.
                  </li>
                  <li>
                    {#if guide.signupsOpen}<a href={resolve('/signup')}>Sign up</a>{:else}Sign up{/if}
                    on the site with your Riot ID and a tracker link.
                  </li>
                  <li>
                    Staff review it and set your rating. Ratings are released when the team
                    calculator opens, on the
                    <a href={resolve('/signup') + '#approved-players'}>signup page</a>.
                  </li>
                  <li>
                    Find a team in #free-agents on Discord, or build one with friends. Its starting
                    five has to fit the team cap.
                  </li>
                </ol>
              </div>

              {#if guide.cap}
                <div class="guide-card">
                  <h3 class="guide-card-title">Team cap</h3>
                  <ul class="guide-cap">
                    <li>
                      The five players on the field must total <b
                        >{guide.cap.minTotal}–{guide.cap.maxTotal}</b
                      > rating, including after a sub comes in.
                    </li>
                    <li>
                      Players who peaked Immortal 2 or higher, have a performance score of
                      <b>{guide.cap.highThreshold} or more</b>, or were set to count by an admin can
                      total at most
                      <b>{guide.cap.maxHighTotal}</b>.
                    </li>
                    <li>
                      At most <b>{guide.cap.maxImmortals}</b> players who peaked Immortal can play at
                      once.
                    </li>
                  </ul>
                  {#if guide.calculatorOpen || data.viewer?.isAdmin}
                    <a href={resolve('/team-balance')} class="guide-inline-link"
                      >Check a lineup in the team calculator</a
                    >
                  {/if}
                </div>
              {/if}
            </div>

            <nav class="guide-links" aria-label="Season links">
              {#if guide.calculatorOpen}
                <a href={resolve('/team-balance')} class="guide-link guide-link-primary"
                  ><Calculator size={15} /> Team calculator</a
                >
              {/if}
              {#if rulebookOpen}
                <a href={resolve('/rulebook')} class="guide-link"><BookOpen size={15} /> Rulebook</a
                >
              {/if}
              {#if faqOpen}
                <a href={resolve('/faq')} class="guide-link"><HelpCircle size={15} /> FAQ</a>
              {/if}
              {#if guide.signupsOpen}
                <a href={resolve('/signup')} class="guide-link"
                  ><ClipboardList size={15} /> Sign up</a
                >
              {/if}
              <a
                href="https://discord.gg/JpTYg2662C"
                class="guide-link"
                target="_blank"
                rel="noopener noreferrer"><DiscordIcon size={15} /> Discord</a
              >
            </nav>
          </details>
        {/if}

        {#if showStandings || showTeams}
          <div class={['ev-pair sheet-section', { 'ev-pair-both': showStandings && showTeams }]}>
            {#if showStandings}
              <section class="ev-pair-cell">
                <div class="sheet-head">
                  <h2 class="sheet-title">Standings</h2>
                  {#if data.leaderboardLabel}
                    <span class="sheet-note head-note">{data.leaderboardLabel}</span>
                  {/if}
                </div>
                <div class="sheet-body">{@render standingsTable()}</div>
              </section>
            {/if}
            {#if showTeams}
              <section class="ev-pair-cell">
                <div class="sheet-head"><h2 class="sheet-title">Teams</h2></div>
                <div class="sheet-body">{@render teamsList()}</div>
              </section>
            {/if}
          </div>
        {/if}

        {#if showBracket}
          <section class="sheet-section">
            <div class="sheet-head"><h2 class="sheet-title">Playoff Bracket</h2></div>
            <div class="sheet-body">{@render bracketView()}</div>
          </section>
        {:else if showPlacements}
          <section class="sheet-section">
            <div class="sheet-head"><h2 class="sheet-title">Playoff Results</h2></div>
            <div class="sheet-body">{@render placementsTable()}</div>
          </section>
        {/if}

        {#if showMatches}
          <section class="sheet-section">
            <div class="sheet-head">
              <h2 class="sheet-title">Matches</h2>
              <span class="sheet-note head-note">Newest first</span>
            </div>
            <div class="sheet-body">
              <!-- Long seasons would run to thousands of pixels, so the list
                   scrolls within a fixed frame instead. -->
              <div class="match-frame match-scroll">{@render matchList()}</div>
            </div>
          </section>
        {/if}

        {#if showMaps}
          <section class="sheet-section">
            <div class="sheet-head"><h2 class="sheet-title">Map Pool</h2></div>
            <div class="sheet-body">{@render mapStrip()}</div>
          </section>
        {/if}

        {#if !guide && !season.summary && teams.length === 0 && matches.length === 0}
          <section class="sheet-section">
            <EmptyState
              icon={ClipboardList}
              title="Nothing recorded yet"
              text="Teams, matches and results for this season show up here as they're added."
              mark={season.name}
            />
          </section>
        {/if}
      {:else if activeTab === 'bracket'}
        <section class="sheet-section">
          {#if showBracket}
            <div class="sheet-head"><h2 class="sheet-title">Playoff Bracket</h2></div>
            <div class="sheet-body">{@render bracketView()}</div>
          {:else}
            <div class="sheet-head"><h2 class="sheet-title">Playoff Results</h2></div>
            <div class="sheet-body">{@render placementsTable()}</div>
          {/if}
        </section>
      {:else if activeTab === 'standings'}
        <section class="sheet-section">
          <div class="sheet-head">
            <h2 class="sheet-title">Standings</h2>
            {#if data.leaderboardLabel}
              <span class="sheet-note head-note">{data.leaderboardLabel}</span>
            {/if}
          </div>
          <div class="sheet-body">{@render standingsTable()}</div>
        </section>
      {:else if activeTab === 'matches'}
        <section class="sheet-section">
          <div class="sheet-head">
            <h2 class="sheet-title">Matches</h2>
            <span class="sheet-note head-note">Newest first</span>
          </div>
          <div class="sheet-body">
            <div class="match-frame">{@render matchList()}</div>
          </div>
        </section>
      {:else if activeTab === 'teams'}
        <section class="sheet-section">
          <div class="sheet-head"><h2 class="sheet-title">Teams</h2></div>
          <div class="sheet-body">{@render teamsList()}</div>
        </section>
      {:else if activeTab === 'maps'}
        <section class="sheet-section">
          <div class="sheet-head"><h2 class="sheet-title">Map Pool</h2></div>
          <div class="sheet-body">{@render mapStrip()}</div>
        </section>
      {/if}

      {#if sections.comments}
        <CommentThread
          entityType="season"
          entityId={season.id}
          comments={data.comments ?? []}
          viewerId={data.viewer?.profileId ?? null}
          isAdmin={data.viewer?.isAdmin ?? false}
          variant="flush"
        />
      {/if}
    </div>
  </div>
</PageContainer>

{#snippet bracketView()}
  <ArchiveBracket
    slots={bracket.slots}
    teams={bracket.teams}
    seeds={bracket.seeds}
    matchIds={bracket.matchIds}
    series={bracket.series}
  />
{/snippet}

{#snippet placementsTable()}
  <div class="table-scroll">
    <table class="data-table">
      <thead>
        <tr>
          <th class="col-place">Place</th>
          <th>Team</th>
        </tr>
      </thead>
      <tbody>
        {#each bracket.placements as row, i (row.team?.id ?? i)}
          <tr>
            <td class="col-place tabular">
              {placeLabel(row.start)}{#if row.end !== row.start}–{placeLabel(row.end)}{/if}
            </td>
            <td>
              {#if row.team}
                <a href={resolve(`teams/${row.team.id}`)} class="team-cell">
                  {#if row.team.logo_url}
                    <img src={row.team.logo_url} alt="" class="cell-logo" />
                  {/if}
                  <span class="team-cell-name">{row.team.name}</span>
                </a>
              {:else}
                <span class="muted">Unknown team</span>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/snippet}

{#snippet teamsList()}
  <div class="team-list">
    {#each sortedTeams as team (team.id)}
      <a
        href={resolve(`teams/${team.id}`)}
        class={['team-item', { 'team-item-disbanded': team.disbanded }]}
      >
        {#if team.logo_url}
          <img src={team.logo_url} alt="" class="team-item-logo" />
        {:else}
          <div class="team-item-logo team-item-logo-blank"></div>
        {/if}
        <div class="team-item-body">
          <div class="team-item-name">{team.name}</div>
          <div class="team-item-meta">
            {#if team.tag}
              <span>[{team.tag}]</span>
            {/if}
            <TeamSeed seed={bracket.seeds?.[team.id] ?? null} />
            {#if team.disbanded}
              <span class="disbanded-chip">Disbanded</span>
            {/if}
          </div>
        </div>
      </a>
    {/each}
  </div>
{/snippet}

{#snippet mapStrip()}
  <div class="map-strip">
    {#each mapPool as map (map.name)}
      <div class={['map-item', { 'map-item-retired': map.retired }]}>
        {#if map.image}
          <img src={map.image} alt="" class="map-thumb" loading="lazy" />
        {:else}
          <div class="map-thumb map-thumb-blank"></div>
        {/if}
        <span class="map-name">{map.name}</span>
        {#if map.retired}
          <span class="map-note">Rotated out</span>
        {/if}
      </div>
    {/each}
  </div>
{/snippet}

{#snippet standingsTable()}
  <div class="table-scroll">
    <table class="data-table">
      <thead>
        <tr>
          <th class="col-rank">#</th>
          <th>Team</th>
          <th class="col-num">Pts</th>
          <th class="col-num">W</th>
          <th class="col-num">L</th>
        </tr>
      </thead>
      <tbody>
        {#each leaderboard as row, i (row.team?.id ?? i)}
          <tr class={{ 'row-disbanded': isDisbanded(row.team?.id) }}>
            <td class="col-rank tabular">{row.rank || i + 1}</td>
            <td>
              {#if row.team}
                <div class="team-cell-wrap">
                  <a href={resolve(`teams/${row.team.id}`)} class="team-cell">
                    {#if row.team.logo_url}
                      <img src={row.team.logo_url} alt="" class="cell-logo" />
                    {/if}
                    <span class="team-cell-name">{row.team.name}</span>
                  </a>
                  <TeamSeed seed={bracket.seeds?.[row.team.id] ?? null} label="Playoff seed" />
                  {#if isDisbanded(row.team.id)}
                    <span class="disbanded-chip">Disbanded</span>
                  {/if}
                </div>
              {:else}
                <span class="muted">Unknown team</span>
              {/if}
            </td>
            <td class="col-num tabular">{row.points}</td>
            <td class="col-num tabular">{row.wins}</td>
            <td class="col-num tabular">{row.losses}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/snippet}

{#snippet matchList()}
  <div class="match-list">
    {#each matches as match (match.id)}
      <a href={resolve(`matches/${match.id}`)} class="match-row">
        <!-- Always rendered, even when empty, so the grid columns line up
             across rows whether or not a match has a designation. -->
        <span class="match-designation">
          {#if match.designation}<span class="designation-chip">{match.designation}</span>{/if}
        </span>
        <div class="match-body">
          <span
            class={[
              'match-team match-team-a',
              {
                'match-winner': match.winner_team_id === match.team_a?.id,
                'match-team-disbanded': isDisbanded(match.team_a?.id),
              },
            ]}
            title={isDisbanded(match.team_a?.id) ? 'Disbanded during this event' : undefined}
          >
            <span class="match-team-name">{match.team_a?.name ?? 'TBD'}</span>
            <TeamSeed seed={bracket.seeds?.[match.team_a?.id ?? ''] ?? null} />
          </span>
          <span class="match-mid">
            {#if match.status === 'completed'}
              <span class="match-score tabular">
                <span class={{ 'score-winner': match.winner_team_id === match.team_a?.id }}
                  >{match.team_a_score}</span
                >–<span class={{ 'score-winner': match.winner_team_id === match.team_b?.id }}
                  >{match.team_b_score}</span
                >
              </span>
            {:else}
              <span class="match-vs">vs</span>
            {/if}
          </span>
          <span
            class={[
              'match-team match-team-b',
              {
                'match-winner': match.winner_team_id === match.team_b?.id,
                'match-team-disbanded': isDisbanded(match.team_b?.id),
              },
            ]}
            title={isDisbanded(match.team_b?.id) ? 'Disbanded during this event' : undefined}
          >
            <TeamSeed seed={bracket.seeds?.[match.team_b?.id ?? ''] ?? null} />
            <span class="match-team-name">{match.team_b?.name ?? 'TBD'}</span>
          </span>
        </div>
        <span class="match-date">{formatDate(match.scheduled_at)}</span>
      </a>
    {/each}
  </div>
{/snippet}

<style src="./page.css"></style>
