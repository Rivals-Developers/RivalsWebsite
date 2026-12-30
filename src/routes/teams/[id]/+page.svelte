<script lang="ts">
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import AdminEditLink from '#lib/components/AdminEditLink.svelte'
  import { Users, ChevronRight } from '@lucide/svelte'
  import MatchOdds from '#lib/components/MatchOdds.svelte'
  import TeamSeed from '#lib/components/TeamSeed.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import RankHistoryChart from '#lib/components/RankHistoryChart.svelte'
  import RosterLineup from './RosterLineup.svelte'
  import TeamHistory from './TeamHistory.svelte'
  import TeamNav from './TeamNav.svelte'
  import { resolve } from '$app/paths'
  import { formatLeftDay } from '#lib/players/roster-dates.ts'
  import { refreshAll } from '$app/navigation'

  let { data }: PageProps = $props()

  const team = $derived(data.team)
  const isAdmin = $derived(data.viewer?.isAdmin ?? false)
  const roster = $derived(data.roster ?? [])
  const formerPlayers = $derived(data.formerPlayers ?? [])
  const history = $derived(data.history)
  const upcomingMatches = $derived(data.upcomingMatches ?? [])
  const matchHistory = $derived(data.matchHistory ?? [])
  const leaderboard = $derived(data.leaderboard ?? null)
  const playoffResult = $derived(data.playoffResult ?? null)
  const seeds = $derived((data.seeds ?? {}) as Record<string, number>)
  const rankHistory = $derived(data.rankHistory ?? [])
  const vetoStats = $derived(data.vetoStats)
  const vetoMaps = $derived(vetoStats?.maps ?? [])
  const hasVetoes = $derived((vetoStats?.vetoes ?? 0) > 0)
  const mapArt = $derived((data.mapArt ?? {}) as Record<string, string>)

  /** Results start folded to the newest few so the card stays short. */
  const RESULTS_SHOWN = 5
  let showAllResults = $state(false)
  const shownResults = $derived(
    showAllResults ? matchHistory : matchHistory.slice(0, RESULTS_SHOWN)
  )

  /** "Attacker 3 · Defender 1", the sides this team chose to start on. */
  const sideNote = $derived.by(() => {
    const sides = vetoStats?.sides
    if (!sides || sides.Attacker + sides.Defender === 0) return null
    return `Attack ${sides.Attacker} · Defense ${sides.Defender}`
  })

  const count = (n: number) => (n > 0 ? String(n) : '—')

  let formerBusy = $state<string | null>(null)
  let formerError = $state<string | null>(null)

  /** Hide a duplicate or mis-entered departure from the list, or bring it back. */
  async function setFormerHidden(membershipIds: number[], hidden: boolean) {
    formerBusy = membershipIds.join(',')
    formerError = null
    try {
      const res = await fetch('/api/admin/former-players', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId: team.id, membershipIds, hidden }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        formerError = body?.message ?? 'Failed to update former player'
        return
      }
      await refreshAll()
    } finally {
      formerBusy = null
    }
  }

  const statsSources = $derived(data.statsSources ?? [])
  /** Label for where the roster numbers come from, e.g. "Season 4 · 4 events". */
  const statsSourceLabel = $derived.by(() => {
    if (statsSources.length === 0) return null
    if (statsSources.length === 1) return statsSources[0]
    const season = data.statsSeasonName
    const events = `${statsSources.length} events`
    return season ? `${season} · ${events}` : events
  })

  function formatLocal(value: string | null | undefined) {
    if (!value) return 'Date TBD'
    return new Date(value).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }

  type TeamRel = { id?: string; name?: string; tag?: string | null; logo_url?: string | null }

  function side(value: unknown): TeamRel | null {
    if (!value) return null
    return (Array.isArray(value) ? value[0] : value) as TeamRel
  }

  function opponentFor(
    match: { team_a_id?: string; team_b_id?: string; team_a?: unknown; team_b?: unknown } | null,
    teamId: string
  ) {
    return side(match?.team_a_id === teamId ? match?.team_b : match?.team_a)
  }

  function scoreFor(
    match: { team_a_id?: string; team_a_score?: unknown; team_b_score?: unknown } | null,
    teamId: string
  ) {
    const a = Number(match?.team_a_score ?? 0)
    const b = Number(match?.team_b_score ?? 0)
    return match?.team_a_id === teamId ? { us: a, them: b } : { us: b, them: a }
  }

  function playerName(player: { display_name?: string | null; player_name?: string | null }) {
    return player.display_name ?? player.player_name ?? 'Player'
  }

  /** Captains and IGLs lead, subs and staff come last; everyone else keeps import order. */
  const sortedRoster = $derived(
    [...roster].sort((a, b) => {
      const rank = (role: string | null | undefined) =>
        ['captain', 'igl', 'player', 'substitute', 'coach', 'manager'].indexOf(role ?? 'player')
      return rank(a.role) - rank(b.role)
    })
  )

  const record = $derived(leaderboard ? `${leaderboard.wins}-${leaderboard.losses}` : null)

  /**
   * Built as a list so absent facts don't leave a dangling separator. Rank and
   * record are in the standings strip right below, so they aren't repeated.
   */
  const heroMeta = $derived.by(() => {
    const parts: string[] = []
    if (team.org) parts.push(String(team.org))
    if (team.created_at) {
      const formed = new Date(team.created_at).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
      parts.push(`Formed ${formed}`)
    }
    if (history?.formerNames.length) parts.push(`Formerly ${history.formerNames.join(', ')}`)
    return parts
  })

  /** "Up 2 places since last week" — the two newest weekly points. */
  const rankTrend = $derived.by(() => {
    if (rankHistory.length < 2) return null
    // In the playoffs the headline is the place locked, not a weekly move.
    const latest = rankHistory[rankHistory.length - 1]
    if (latest.playoff) return latest.playoff.label
    const moved =
      rankHistory[rankHistory.length - 2].rank - rankHistory[rankHistory.length - 1].rank
    if (moved === 0) return 'No change since last week'
    const places = Math.abs(moved) === 1 ? 'place' : 'places'
    return `${moved > 0 ? 'Up' : 'Down'} ${Math.abs(moved)} ${places} since last week`
  })

  const wonCount = $derived(
    matchHistory.filter((m) => {
      const score = scoreFor(m, team.id)
      return score.us > score.them
    }).length
  )

  /** The last five results, oldest first, so the newest sits at the end. */
  const form = $derived(
    matchHistory
      .slice(0, 5)
      .map((m) => {
        const score = scoreFor(m, team.id)
        return { id: m.id, won: score.us > score.them }
      })
      .reverse()
  )

  /** An overdue match with no result yet stays listed, but isn't "next" if another is coming. */
  const nextMatch = $derived(
    upcomingMatches.find((m) => m.status === 'live') ??
      upcomingMatches.find((m) => m.scheduled_at && Date.parse(m.scheduled_at) > Date.now()) ??
      upcomingMatches[0] ??
      null
  )
  const nextLabel = $derived.by(() => {
    if (nextMatch?.status === 'live') return 'Live now'
    const overdue = nextMatch?.scheduled_at && Date.parse(nextMatch.scheduled_at) <= Date.now()
    return overdue ? 'Awaiting result' : 'Next match'
  })
  const nextOpponent = $derived(opponentFor(nextMatch, team.id))
  const otherMatches = $derived(upcomingMatches.filter((m) => m !== nextMatch))

  /**
   * Team history spans the page, unless the matches are well short of the maps and rank
   * beside them: then it fills the space under the matches. Rough heights in rem.
   */
  const historyBesideMaps = $derived.by(() => {
    const ROW = 3.25
    const matches =
      (nextMatch ? 14 : 8) +
      (otherMatches.length > 0 ? 2 + otherMatches.length * ROW : 0) +
      (matchHistory.length > 0 ? 2 + shownResults.length * ROW : 8) +
      (matchHistory.length > RESULTS_SHOWN ? 3 : 0)
    const maps = vetoMaps.length > 0 ? 8 + vetoMaps.length * ROW : 0
    const rank = rankHistory.length >= 2 ? 14 : 0
    return maps + rank - matches > 6
  })

  const matchesNote = $derived.by(() => {
    const parts: string[] = []
    if (upcomingMatches.length > 0) parts.push(`${upcomingMatches.length} upcoming`)
    if (matchHistory.length > 0) {
      parts.push(`${wonCount}-${matchHistory.length - wonCount} in last ${matchHistory.length}`)
    }
    return parts.join(' · ')
  })
</script>

<svelte:head><title>{team.name}</title></svelte:head>

<!-- Name, tag and logo changes, and the team's other seasons -->
{#snippet teamHistory()}
  {#if history && (isAdmin || history.changes.length > 0 || history.seasons.length > 0)}
    <TeamHistory teamId={team.id} {history} {isAdmin} continuesOptions={data.continuesOptions} />
  {/if}
{/snippet}

<PageContainer>
  <div class="team-page">
    {#if data.event}
      <TeamNav teamId={team.id} season={data.event} teams={data.seasonTeams} />
    {/if}
    <article class="sheet">
      <!-- Identity -->
      <header class="hero">
        {#if team.logo_url}
          <img src={team.logo_url} alt="{team.name} logo" class="hero-logo" />
        {:else}
          <div class="hero-logo hero-logo-empty" aria-hidden="true">
            {team.tag ?? team.name.slice(0, 1)}
          </div>
        {/if}

        <div class="hero-body">
          <div class="hero-title-row">
            <h1 class="hero-name">
              {team.name}
              {#if team.tag}<span class="hero-tag">[{team.tag}]</span>{/if}
            </h1>
            <TeamSeed seed={data.seed ?? null} />
            {#if isAdmin}
              <AdminEditLink
                href="/admin?tab=teams&team={team.id}"
                label="Edit Team"
                class="hero-admin"
              />
            {/if}
          </div>

          {#if heroMeta.length > 0}
            <div class="hero-meta">
              {#each heroMeta as part, i (part)}
                {#if i > 0}<span class="meta-dot">·</span>{/if}
                <span>{part}</span>
              {/each}
            </div>
          {/if}

          {#if team.about}
            <p class="hero-about">{team.about}</p>
          {/if}
        </div>
      </header>

      <!-- Standings and form, docked to the hero -->
      {#if playoffResult || leaderboard || form.length > 0}
        <dl class="strip">
          {#if playoffResult}
            <div class="strip-cell strip-playoffs">
              <dt>Playoffs</dt>
              <dd class={{ 'stat-first': playoffResult.champion }}>{playoffResult.label}</dd>
            </div>
          {/if}
          {#if leaderboard}
            <div class="strip-cell">
              <dt>{playoffResult ? 'Regular season' : 'Rank'}</dt>
              <dd class={{ 'stat-first': leaderboard.rank === 1 && !playoffResult }}>
                #{leaderboard.rank}
              </dd>
            </div>
            <div class="strip-cell">
              <dt>Series</dt>
              <dd>{record}</dd>
            </div>
            <div class="strip-cell">
              <dt>Points</dt>
              <dd>{leaderboard.points}</dd>
            </div>
            <div class="strip-cell">
              <dt>Round diff</dt>
              <dd
                class={{
                  'stat-pos': Number(leaderboard.round_diff) > 0,
                  'stat-neg': Number(leaderboard.round_diff) < 0,
                }}
              >
                {Number(leaderboard.round_diff) > 0 ? '+' : ''}{leaderboard.round_diff}
              </dd>
            </div>
          {/if}
          {#if form.length > 0}
            <div class="strip-cell strip-form">
              <dt>Form</dt>
              <dd class="form">
                {#each form as result (result.id)}
                  <span class={['row-badge', result.won ? 'row-win' : 'row-loss']}>
                    {result.won ? 'W' : 'L'}
                  </span>
                {/each}
              </dd>
            </div>
          {/if}
        </dl>
      {/if}

      <!-- Roster -->
      <section class="roster-section" aria-labelledby="roster-title">
        <div class="sheet-head">
          <h2 class="sheet-title" id="roster-title">Roster</h2>
          {#if statsSourceLabel}
            <span class="sheet-note" title={statsSources.join(' · ')}>{statsSourceLabel}</span>
          {/if}
        </div>

        {#if roster.length > 0}
          <RosterLineup players={sortedRoster} />
        {/if}
        {#if roster.length === 0 || formerPlayers.length > 0 || !data.statsSeasonName}
          <div class="sheet-body">
            {#if roster.length === 0}
              <EmptyState
                size="sm"
                icon={Users}
                title="No active players"
                text="Players show up here once they're on this team's roster."
              />
            {/if}

            {#if formerPlayers.length > 0}
              <details class="former">
                <summary>
                  <ChevronRight size={13} class="former-chev" />
                  Former players · {formerPlayers.length}
                </summary>
                <ul class="former-list">
                  {#each formerPlayers as player, fi (player.profile_id ?? `former-${fi}`)}
                    <li class={['former-row', { 'former-hidden': player.hidden }]}>
                      {#if player.profile_id}
                        <a href={resolve(`players/${player.profile_id}`)} class="former-name">
                          {playerName(player)}
                        </a>
                      {:else}
                        <span class="former-name">{playerName(player)}</span>
                      {/if}
                      <span class="former-trail">
                        <span class="former-dates">
                          {player.hidden ? 'Hidden · ' : ''}Left {formatLeftDay(player.left_at)}
                        </span>
                        {#if isAdmin}
                          <button
                            type="button"
                            class="former-action"
                            disabled={formerBusy !== null}
                            title={player.hidden
                              ? 'Show this player in the list again'
                              : 'Hide from this list (duplicate or mis-entered name)'}
                            onclick={() => setFormerHidden(player.membership_ids, !player.hidden)}
                          >
                            {formerBusy === player.membership_ids.join(',')
                              ? '…'
                              : player.hidden
                                ? 'Restore'
                                : 'Hide'}
                          </button>
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
                {#if formerError}<p class="former-error">{formerError}</p>{/if}
              </details>
            {/if}

            {#if !data.statsSeasonName}
              <p class="empty-note">
                Player stats appear once this team is in a season with imported stats.
              </p>
            {/if}
          </div>
        {/if}
      </section>

      <div class={['cols', { 'cols-single': vetoMaps.length === 0 && rankHistory.length < 2 }]}>
        <div class="col">
          <!-- Matches: fixtures first, then results -->
          <section aria-labelledby="matches-title">
            <div class="sheet-head">
              <h2 class="sheet-title" id="matches-title">Matches</h2>
              {#if matchesNote}<span class="sheet-note">{matchesNote}</span>{/if}
            </div>

            <div class="sheet-body">
              {#if !nextMatch}
                <h3 class="group">Upcoming</h3>
                <EmptyState
                  size="sm"
                  title="No matches scheduled"
                  text="Upcoming matches show up here once they're set."
                />
              {:else}
                <a href={resolve(`matches/${nextMatch.id}`)} class="next">
                  <span class="next-head">
                    <span>{nextLabel}</span>
                    <span>{formatLocal(nextMatch.scheduled_at)}</span>
                  </span>
                  {#each [team, nextOpponent] as entry, i (i)}
                    {#if i === 1}<span class="next-vs">vs</span>{/if}
                    <span class="next-team">
                      {#if entry?.logo_url}
                        <img src={entry.logo_url} alt="" class="next-logo" />
                      {:else}
                        <span class="next-logo next-logo-empty" aria-hidden="true">
                          {entry?.tag ?? '?'}
                        </span>
                      {/if}
                      <strong>{entry?.name ?? 'TBD'}</strong>
                    </span>
                  {/each}
                  {#if data.odds[nextMatch.id]?.players}
                    <span class="next-odds">
                      <MatchOdds odds={data.odds[nextMatch.id]} teamA={team} teamB={nextOpponent} />
                    </span>
                  {/if}
                </a>
              {/if}
              {#if otherMatches.length > 0}
                <h3 class="group">Also scheduled</h3>
                <div class="match-rows">
                  {#each otherMatches as match (match.id)}
                    {const opp = $derived(opponentFor(match, team.id))}
                    <a href={resolve(`matches/${match.id}`)} class="match-row">
                      <span class="row-badge row-badge-vs">vs</span>
                      <span class="row-seed">
                        <TeamSeed seed={opp?.id ? (seeds[opp.id] ?? null) : null} />
                      </span>
                      {#if opp?.logo_url}
                        <img src={opp.logo_url} alt="" class="row-logo" />
                      {:else}
                        <span class="row-logo row-logo-empty" aria-hidden="true">
                          {opp?.tag ?? '?'}
                        </span>
                      {/if}
                      <span class="row-main">
                        <span class="row-name">
                          {opp?.name ?? 'TBD'}
                          {#if opp?.tag}<span class="row-tag">[{opp.tag}]</span>{/if}
                        </span>
                        <span class="row-sub">{formatLocal(match.scheduled_at)}</span>
                      </span>
                      <span class="row-when">{formatLocal(match.scheduled_at)}</span>
                    </a>
                  {/each}
                </div>
              {/if}

              <h3 class="group">Results</h3>
              {#if matchHistory.length === 0}
                <EmptyState
                  size="sm"
                  title="No results yet"
                  text="Finished matches show up here with their scores."
                />
              {:else}
                <div class="match-rows">
                  {#each shownResults as match (match.id)}
                    {const opp = $derived(opponentFor(match, team.id))}
                    {const score = $derived(scoreFor(match, team.id))}
                    {const won = $derived(score.us > score.them)}
                    <a href={resolve(`matches/${match.id}`)} class="match-row">
                      <span
                        class={['row-badge', { 'row-win': won, 'row-loss': !won }]}
                        aria-label={won ? 'Win' : 'Loss'}
                      >
                        {won ? 'W' : 'L'}
                      </span>
                      <span class="row-seed">
                        <TeamSeed seed={opp?.id ? (seeds[opp.id] ?? null) : null} />
                      </span>
                      {#if opp?.logo_url}
                        <img src={opp.logo_url} alt="" class="row-logo" />
                      {:else}
                        <span class="row-logo row-logo-empty" aria-hidden="true">
                          {opp?.tag ?? '?'}
                        </span>
                      {/if}
                      <span class="row-main">
                        <span class="row-name">
                          {opp?.name ?? 'Unknown'}
                          {#if opp?.tag}<span class="row-tag">[{opp.tag}]</span>{/if}
                        </span>
                        <span class="row-sub">{formatLocal(match.scheduled_at)}</span>
                      </span>
                      <span class="row-score">
                        <b class="score-us">{score.us}</b>
                        <span class="score-sep">–</span>
                        <b>{score.them}</b>
                      </span>
                      <span class="row-when">{formatLocal(match.scheduled_at)}</span>
                    </a>
                  {/each}
                </div>
                {#if matchHistory.length > RESULTS_SHOWN}
                  <button
                    type="button"
                    class="results-toggle"
                    aria-expanded={showAllResults}
                    onclick={() => (showAllResults = !showAllResults)}
                  >
                    {showAllResults ? 'Show fewer' : `Show all ${matchHistory.length} results`}
                  </button>
                {/if}
              {/if}
            </div>
          </section>
          {#if historyBesideMaps}{@render teamHistory()}{/if}
        </div>

        <div class="col">
          <!-- Map veto: site vetoes plus every played map -->
          {#if vetoMaps.length > 0}
            <section aria-labelledby="veto-title">
              <div class="sheet-head">
                <h2 class="sheet-title" id="veto-title">Maps</h2>
                <span class="sheet-note">
                  {hasVetoes
                    ? `${vetoStats.vetoes} site veto${vetoStats.vetoes === 1 ? '' : 'es'}`
                    : 'No site vetoes yet'}
                </span>
              </div>
              <div class="sheet-body">
                <div class={['veto-head', { 'veto-wide': hasVetoes }]} aria-hidden="true">
                  <span>Map</span>
                  {#if hasVetoes}
                    <span class="num" title="Picked by this team">Pick</span>
                    <span class="num" title="Banned by this team">Ban</span>
                  {/if}
                  <span class="num" title="Maps won and lost">W–L</span>
                </div>
                <ul class="roster">
                  {#each vetoMaps as m (m.map)}
                    {const art = $derived(mapArt[m.map.toLowerCase()])}
                    <li
                      class={['veto-row', { 'veto-wide': hasVetoes, 'veto-art': art }]}
                      style:--art={art ? `url("${art}")` : null}
                    >
                      <span class="veto-map">{m.map}</span>
                      {#if hasVetoes}
                        <span
                          class={['num', { 'veto-pick': m.picks > 0 }]}
                          title="Picked by this team"
                        >
                          {count(m.picks)}
                        </span>
                        <span
                          class={['num', { 'veto-ban': m.bans > 0 }]}
                          title="Banned by this team"
                        >
                          {count(m.bans)}
                        </span>
                      {/if}
                      <span
                        class={[
                          'num',
                          { 'stat-pos': m.wins > m.losses, 'stat-neg': m.losses > m.wins },
                        ]}
                        title="Maps won and lost"
                      >
                        {m.wins + m.losses > 0 ? `${m.wins}–${m.losses}` : '—'}
                      </span>
                    </li>
                  {/each}
                </ul>
                {#if vetoStats.firstBan || sideNote}
                  <dl class="veto-facts">
                    {#if vetoStats.firstBan}
                      <div>
                        <dt>Usual first ban</dt>
                        <dd>{vetoStats.firstBan.map} ({vetoStats.firstBan.count}×)</dd>
                      </div>
                    {/if}
                    {#if sideNote}
                      <div>
                        <dt>Side choice</dt>
                        <dd>{sideNote}</dd>
                      </div>
                    {/if}
                  </dl>
                {/if}
              </div>
            </section>
          {/if}
          <!-- Rank by week -->
          {#if rankHistory.length >= 2}
            <section class="col-section" aria-labelledby="trend-title">
              <div class="sheet-head">
                <h2 class="sheet-title" id="trend-title">Rank by week</h2>
                {#if rankTrend}<span class="sheet-note">{rankTrend}</span>{/if}
              </div>
              <div class="sheet-body">
                <RankHistoryChart points={rankHistory} />
              </div>
            </section>
          {/if}
        </div>
      </div>
      {#if !historyBesideMaps}{@render teamHistory()}{/if}
    </article>
  </div>
</PageContainer>

<style src="./page.css"></style>
