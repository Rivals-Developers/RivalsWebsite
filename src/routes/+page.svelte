<script lang="ts">
  import type { PageProps } from './$types'
  import { resolve } from '$app/paths'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { AlertTriangle, ArrowRight } from '@lucide/svelte'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import HomeHero from '#lib/components/home/HomeHero.svelte'
  import StandingsPreview from '#lib/components/home/StandingsPreview.svelte'
  import MatchCard from '#lib/components/MatchCard.svelte'
  import LatestArticles from '#lib/components/articles/LatestArticles.svelte'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import { isMatchLive, isMatchUpcoming } from '#lib/matches/live.ts'
  import { externalEvents } from '#lib/stores/external-events.svelte.ts'

  let { data }: PageProps = $props()

  const seeds = $derived((data.seeds ?? {}) as Record<string, number>)

  /** External events (Shitter League) only show when the visitor opts in. */
  const upcoming = $derived(
    externalEvents.show && data.upcomingAll ? data.upcomingAll : data.upcoming
  )
  const recentResults = $derived(
    externalEvents.show && data.recentResultsAll ? data.recentResultsAll : data.recentResults
  )

  /**
   * A match that has reached its start time still reads as "scheduled" until
   * an admin edits it, so live is derived from the clock — same rule as the
   * /matches feed. Ticks so the hero flips to live and the countdown moves.
   */
  let now = $state(Date.now())
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 15_000)
    return () => clearInterval(id)
  })

  type OpenMatch = (typeof upcoming)[number]
  const isLive = (match: OpenMatch) => isMatchLive(match, now)
  const isUpcoming = (match: OpenMatch) => isMatchUpcoming(match, now)

  /** Prefer a match marked live with a stream, then any marked live, then the latest to start. */
  const liveMatch = $derived.by(() => {
    const marked = upcoming.filter((m) => m.status === 'live')
    return (
      marked.find((m) => m.streams.some((s) => s.stream_url)) ??
      marked[0] ??
      upcoming.findLast(isLive) ??
      null
    )
  })
  const nextMatch = $derived(upcoming.find(isUpcoming) ?? null)

  const featured = $derived(liveMatch ?? nextMatch ?? recentResults[0] ?? null)
  const featuredKind = $derived(liveMatch ? 'live' : nextMatch ? 'next' : 'result')
  /** Below this many upcoming matches, recent results fill out the column. */
  const MIN_UPCOMING = 3
  /** Rows in the column beside the standings, so it's about as tall as the sidebar. */
  const LIST_ROWS = 5
  /** The newest results to draw from without the standings, when the sidebar is short. */
  const SHORT_RESULTS = 3

  /** Live first, then the soonest few, without the match already in the hero. */
  const upNext = $derived(
    [...upcoming.filter(isLive), ...upcoming.filter(isUpcoming)]
      .filter((m) => m.id !== featured?.id)
      .slice(0, LIST_ROWS)
  )
  /** During signups the page is about the next season. */
  const showStandings = $derived(!data.upcomingSignup && data.standings.length > 0)
  const results = $derived.by(() => {
    const pool = showStandings ? recentResults : recentResults.slice(0, SHORT_RESULTS)
    return pool.filter((m) => m.id !== featured?.id).slice(0, LIST_ROWS - upNext.length)
  })
  const showResults = $derived(upNext.length < MIN_UPCOMING)
</script>

<svelte:head>
  <title>Rivals</title>
</svelte:head>

<PageContainer>
  <div class="home">
    {#if data.unreachable}
      <div class="error-state">
        <AlertTriangle size={20} />
        <p>Couldn't reach the server — some of this page may be missing. Try again in a moment.</p>
      </div>
    {/if}

    <HomeHero
      season={data.season}
      upcomingSignup={data.upcomingSignup}
      signupsOpen={data.signupsOpen ?? false}
      rulebookPublished={data.rulebookPublished ?? false}
      faqPublished={data.faqPublished ?? false}
      calculatorOpen={data.calculatorOpen ?? false}
      hasActivePickem={data.hasActivePickem ?? false}
      {featured}
      {featuredKind}
      odds={featured ? data.odds[featured.id] : undefined}
      {seeds}
      stats={data.stats}
      {now}
    />

    <div
      class={[
        'home-grid',
        { 'home-grid-solo': data.latestArticles.length === 0 && !showStandings },
      ]}
    >
      <section class="home-section home-schedule">
        <header class="section-head">
          <h2>
            {upNext.length === 0
              ? 'Latest results'
              : upNext.some((m) => isLive(m))
                ? 'Live and next'
                : 'Next matches'}
          </h2>
          <a href={resolve('/matches')} class="section-link">
            Full schedule <ArrowRight size={14} />
          </a>
        </header>

        {#if upNext.length > 0}
          <div class="ruled">
            {#each upNext as match (match.id)}
              <MatchCard {match} {seeds} live={isLive(match)} odds={data.odds[match.id]} />
            {/each}
          </div>
        {/if}

        {#if showResults && results.length > 0}
          {#if upNext.length > 0}
            <h3 class="section-subhead">Latest results</h3>
          {/if}
          <div class="ruled">
            {#each results as match (match.id)}
              <MatchCard {match} {seeds} />
            {/each}
          </div>
        {:else if upNext.length === 0}
          <EmptyState
            size="sm"
            title={featured ? 'No other matches yet' : 'No matches scheduled yet'}
            text="The next matches show up here once they're set."
          />
        {/if}
      </section>

      <!-- Recent Discussion lives on /matches; the home sidebar is for the season and articles. -->
      {#if data.latestArticles.length > 0 || showStandings}
        <aside class="home-side">
          {#if showStandings}
            <section>
              <header class="section-head">
                <h2>Standings</h2>
                <a href={resolve('/leaderboard')} class="section-link">
                  Full table <ArrowRight size={14} />
                </a>
              </header>
              <StandingsPreview teams={data.standings} />
            </section>
          {/if}
          {#if data.latestArticles.length > 0}
            <div class="home-side-articles">
              <div class="home-side-fill">
                <LatestArticles articles={data.latestArticles} fill />
              </div>
            </div>
          {/if}
        </aside>
      {/if}
    </div>

    <section class="discord-band">
      <div>
        <h2>Join the community</h2>
        <p>Scrims, signups, announcements, and match-day chatter all happen on Discord.</p>
      </div>
      <a
        href="https://discord.gg/JpTYg2662C"
        target="_blank"
        rel="noopener noreferrer"
        class="discord-btn"
      >
        <DiscordIcon size={18} /> Join the Discord
      </a>
    </section>
  </div>
</PageContainer>

<style src="./page.css"></style>
