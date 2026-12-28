<script lang="ts" module>
  /** Cards drawn at first, and added each time the reader nears the end of the list. */
  const CARDS_PER_STEP = 40
  /** How far the reader had scrolled, so Back can return to the same card. */
  let cardsWhenLeft = CARDS_PER_STEP
  type Tab = 'upcoming' | 'completed'
  let tabWhenLeft: Tab = 'upcoming'
</script>

<script lang="ts">
  import { beforeNavigate } from '$app/navigation'
  import { navigating } from '$app/state'
  import { scrollFade } from '#lib/attachments/scroll-fade.ts'
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import { AlertTriangle, CalendarX, ChevronDown } from '@lucide/svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import MatchCard from '#lib/components/MatchCard.svelte'
  import RecentActivity from '#lib/components/RecentActivity.svelte'
  import { untrack } from 'svelte'
  import ExternalEventsToggle from '#lib/components/ExternalEventsToggle.svelte'
  import { externalEvents } from '#lib/stores/external-events.svelte.ts'
  import { isMatchLive, isMatchUpcoming } from '#lib/matches/live.ts'
  import { formatMatchDay, formatMatchWeek } from '#lib/format/match-time.ts'

  let { data }: PageProps = $props()
  const allMatches = $derived(data.matches ?? [])
  const hasExternal = $derived(allMatches.some((m) => m.external))
  const matches = $derived(externalEvents.show ? allMatches : allMatches.filter((m) => !m.external))
  const loadFailed = $derived(data.loadFailed ?? false)
  const unreachable = $derived(data.unreachable ?? false)
  let searchQuery = $state('')
  let activeTab = $state<Tab>(navigating.type === 'popstate' ? tabWhenLeft : 'upcoming')

  /**
   * `status` on a match only changes when an admin edits it, so a match that
   * has reached its start time still reads as "scheduled". The page therefore
   * derives state from the clock, with the stored status as an override.
   *
   * Ticks so a match moves into Live now on its own without a page refresh.
   */
  let now = $state(Date.now())
  $effect(() => {
    const id = setInterval(() => (now = Date.now()), 30_000)
    return () => clearInterval(id)
  })

  const isLive = (match: any) => isMatchLive(match, now)
  const isUpcoming = (match: any) => isMatchUpcoming(match, now)
  /** Over: has a result, or its time has passed and it is still waiting on one. */
  const isPast = (match: any) => !isLive(match) && !isUpcoming(match)

  const query = $derived(searchQuery.trim().toLowerCase())
  function matchesSearch(match: any) {
    return `${teamName(match.team_a)} ${teamName(match.team_b)}`.toLowerCase().includes(query)
  }

  /** Shown above the tabs whichever one is open. */
  const liveMatches = $derived(
    matches.filter((m) => isLive(m) && matchesSearch(m)).sort(soonestFirst)
  )

  const filteredMatches = $derived(
    activeTab === 'completed'
      ? matches
          .filter((m) => isPast(m) && matchesSearch(m))
          .sort((a, b) => playedTime(b) - playedTime(a))
      : matches.filter((m) => isUpcoming(m) && matchesSearch(m)).sort(soonestFirst)
  )

  /** Undated matches go last. Two of them are Infinity - Infinity, so compare first. */
  function soonestFirst(a: any, b: any) {
    const [at, bt] = [scheduledTime(a), scheduledTime(b)]
    return at === bt ? 0 : at - bt
  }

  function scheduledTime(match: any) {
    return match.scheduled_at ? new Date(match.scheduled_at).getTime() : Infinity
  }

  /**
   * When the match was actually played.
   *
   * `ended_at` is stamped at the moment an admin marks a match completed, so
   * for a backfilled result it is the data-entry time, not the match date.
   * The scheduled date is the real one; `ended_at` is only a fallback for
   * matches that never had a date set.
   */
  function playedTime(match: any) {
    const value = match.scheduled_at ?? match.ended_at
    return value ? new Date(value).getTime() : 0
  }

  const upcomingCount = $derived(matches.filter(isUpcoming).length)
  const completedCount = $derived(matches.filter(isPast).length)

  function teamName(value: unknown) {
    if (!value) return 'Team'
    if (Array.isArray(value)) return (value[0] as { name?: string } | undefined)?.name ?? 'Team'
    return (value as { name?: string }).name ?? 'Team'
  }

  /** Standings position for a team, from its own season's leaderboard. */
  const seeds = $derived((data.seeds ?? {}) as Record<string, number>)

  const tabs = $derived([
    { id: 'upcoming' as const, label: 'Upcoming', count: upcomingCount },
    { id: 'completed' as const, label: 'Completed', count: completedCount },
  ])

  /**
   * The filtered list split into labelled runs. Upcoming matches go by day, as on
   * the scrim board, since a night often has several. Past ones go by week: most
   * past days had a single match, so a day label would sit over nearly every card.
   * Each match keeps its position in the whole list for the cuts below. Stops at the
   * end of the group that holds the last card drawn, so counts are always complete.
   */
  const byWeek = $derived(activeTab === 'completed')
  const today = $derived(formatMatchDay(new Date(now).toISOString()))
  const thisWeek = $derived(formatMatchWeek(new Date(now).toISOString()))
  const dayGroups = $derived.by(() => {
    type Group = {
      key: string
      start: number
      items: { match: any; index: number }[]
    }
    const out: Group[] = []
    for (const [index, match] of filteredMatches.entries()) {
      const when = match.scheduled_at ?? match.ended_at
      const key = (byWeek ? formatMatchWeek(when) : formatMatchDay(when)) ?? 'Date TBD'
      const last = out.at(-1)
      if (last?.key === key) last.items.push({ match, index })
      else if (index >= cardLimit) break
      else out.push({ key, start: index, items: [{ match, index }] })
    }
    return out
  })

  /** The feed is every match on record, so only the cards near the reader are drawn. */
  let cardLimit = $state(navigating.type === 'popstate' ? cardsWhenLeft : CARDS_PER_STEP)
  beforeNavigate(() => {
    cardsWhenLeft = cardLimit
    tabWhenLeft = activeTab
  })

  /** Draws more cards when `node`, at the end of the list, comes within reach. */
  function drawMoreNear(node: HTMLElement) {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) cardLimit += CARDS_PER_STEP
      },
      { rootMargin: '1200px 0px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }

  const recentComments = $derived(data.recentComments ?? [])

  /**
   * Match cards are tall, so on narrow screens the list is trimmed to keep the
   * discussion feed below it reachable. The cut is made in CSS rather than by
   * slicing the array, so the desktop layout keeps the full list without
   * needing a media query in JS.
   */
  const MOBILE_MATCH_LIMIT = 5
  let showAllOnMobile = $state(false)
  const hiddenOnMobile = $derived(Math.max(0, filteredMatches.length - MOBILE_MATCH_LIMIT))

  let opened = false
  // Changing the filter gives a different list, so collapse it again.
  $effect(() => {
    void activeTab
    void searchQuery
    void externalEvents.show
    untrack(() => {
      showAllOnMobile = false
      // The first run is the page opening, where Back may have restored the limit.
      if (opened) cardLimit = CARDS_PER_STEP
      opened = true
    })
  })
</script>

{#snippet otherTab()}
  {@const other = activeTab === 'upcoming' ? 'completed' : 'upcoming'}
  <button type="button" onclick={() => (activeTab = other)}>Show {other} matches</button>
{/snippet}

<PageContainer>
  <div class="feed-page">
    <PageHeading title="Matches" subtitle="Upcoming, live, and completed matches." />

    {#if liveMatches.length > 0}
      <section
        class="live-now"
        class:has-several={liveMatches.length > 1}
        aria-labelledby="live-now-title"
      >
        <h2 id="live-now-title"><span class="live-dot"></span>Live now</h2>
        <div class="live-cards">
          {#each liveMatches as match (match.id)}
            <div class="ruled"><MatchCard {match} {seeds} live /></div>
          {/each}
        </div>
      </section>
    {/if}

    <!-- Tab bar -->
    <div class="tab-bar">
      <div {@attach scrollFade} class="seg-tabs">
        {#each tabs as tab (tab.id)}
          <button
            type="button"
            class={['seg-tab', { 'is-active': activeTab === tab.id }]}
            onclick={() => (activeTab = tab.id)}
          >
            <span>{tab.label}</span>
            <span class="seg-tab-count">{tab.count}</span>
          </button>
        {/each}
      </div>
      <div class="tab-search">
        {#if hasExternal}
          <ExternalEventsToggle label="External events" />
        {/if}
        <input bind:value={searchQuery} class="feed-search" placeholder="Search teams..." />
      </div>
    </div>

    <div class="feed-layout">
      <aside class="feed-aside">
        <RecentActivity comments={recentComments} />
      </aside>

      <div class="feed-main">
        <!-- Match list -->
        {#if loadFailed}
          <!-- Never show "no matches" for a failed load; that reads as an empty
             league rather than a temporary outage. -->
          <div class="error-state">
            <AlertTriangle size={22} />
            <div>
              <p class="error-title">
                {unreachable ? "Couldn't reach the server" : 'Failed to load matches'}
              </p>
              <p class="error-text">
                {unreachable
                  ? 'The connection timed out. This is usually temporary — try again in a moment.'
                  : 'Something went wrong loading the schedule.'}
              </p>
            </div>
            <button type="button" class="retry-btn" onclick={() => location.reload()}>
              Retry
            </button>
          </div>
        {:else if filteredMatches.length === 0}
          {#if matches.length === 0}
            <EmptyState
              icon={CalendarX}
              title="No matches yet"
              text="The schedule shows up here once this season's matches are set."
              mark="No matches"
            />
          {:else if searchQuery.trim()}
            <EmptyState size="sm" title="No {activeTab} matches for “{searchQuery.trim()}”">
              <p>Search by team name.</p>
              {#snippet actions()}
                {@render otherTab()}
                <button type="button" onclick={() => (searchQuery = '')}>Clear search</button>
              {/snippet}
            </EmptyState>
          {:else}
            <EmptyState
              size="sm"
              title={activeTab === 'upcoming' ? 'Nothing scheduled ahead' : 'No results yet'}
              text={activeTab === 'upcoming'
                ? 'Upcoming matches show here once they are scheduled.'
                : 'Finished matches show here with their scores.'}
            >
              {#snippet actions()}
                {@render otherTab()}
              {/snippet}
            </EmptyState>
          {/if}
        {:else}
          <div class={['match-list', { 'match-list-collapsed': !showAllOnMobile }]}>
            {#each dayGroups as group, g (g)}
              <section class={['day-group', { 'over-limit': group.start >= MOBILE_MATCH_LIMIT }]}>
                <h2
                  class={[
                    'feed-day',
                    { 'is-today': byWeek ? group.key === thisWeek : group.key === today },
                  ]}
                >
                  {#if byWeek && group.key === thisWeek}<span class="feed-day-today">This week</span
                    >{:else if !byWeek && group.key === today}<span class="feed-day-today"
                      >Today</span
                    >{/if}{group.key}
                  <span class="feed-day-n"
                    >{group.items.length} {group.items.length === 1 ? 'match' : 'matches'}</span
                  >
                </h2>
                <div class="ruled">
                  {#each group.items.slice(0, cardLimit - group.start) as { match, index } (match.id)}
                    <div class={['match-slot', { 'over-limit': index >= MOBILE_MATCH_LIMIT }]}>
                      <MatchCard {match} {seeds} timeOnly={!byWeek} awaitingResult={byWeek} />
                    </div>
                  {/each}
                </div>
              </section>
            {/each}
            {#if filteredMatches.length > cardLimit}
              <!-- Keyed: an observer only reports changes, and the end may still be in reach. -->
              {#key cardLimit}
                <div class="over-limit" aria-hidden="true" {@attach drawMoreNear}></div>
              {/key}
            {/if}
          </div>

          {#if !showAllOnMobile && hiddenOnMobile > 0}
            <button type="button" class="show-more" onclick={() => (showAllOnMobile = true)}>
              <span>Show {hiddenOnMobile} more {hiddenOnMobile === 1 ? 'match' : 'matches'}</span>
              <ChevronDown size={15} />
            </button>
          {/if}
        {/if}
      </div>
    </div>
  </div>
</PageContainer>

<style src="./page.css"></style>
