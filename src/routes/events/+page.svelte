<script lang="ts">
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import { ChevronRight, Trophy } from '@lucide/svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { resolve } from '$app/paths'
  import ExternalEventsToggle from '#lib/components/ExternalEventsToggle.svelte'
  import { externalEvents } from '#lib/stores/external-events.svelte.ts'

  let { data }: PageProps = $props()
  const hideExternal = $derived(!externalEvents.show)
  const allSeasons = $derived(data.seasons ?? [])
  const externalCount = $derived(allSeasons.filter((s) => s.external).length)
  const seasons = $derived(hideExternal ? allSeasons.filter((s) => !s.external) : allSeasons)

  type Season = (typeof allSeasons)[number]

  // Current, then not-yet-started, then finished seasons; empty groups drop out.
  const groups = $derived(
    [
      { label: 'Current', rows: seasons.filter((s) => s.is_active) },
      { label: 'Upcoming', rows: seasons.filter((s) => !s.is_active && s.upcoming) },
      { label: 'Past', rows: seasons.filter((s) => !s.is_active && !s.upcoming) },
    ].filter((g) => g.rows.length > 0)
  )

  function formatRange(startsOn: string | null, endsOn: string | null) {
    if (!startsOn && !endsOn) return 'Dates TBD'
    // Calendar days, read and shown as UTC so no time zone can shift them a day.
    const date = (d: string) => new Date(`${d}T00:00:00Z`)
    const fmt = (d: string, withYear = true) =>
      date(d).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        ...(withYear ? { year: 'numeric' } : {}),
        timeZone: 'UTC',
      })
    if (startsOn && endsOn) {
      // Drop the first year when both ends share one: "Mar 28 – Jul 5, 2026".
      const sameYear = date(startsOn).getUTCFullYear() === date(endsOn).getUTCFullYear()
      return `${fmt(startsOn, !sameYear)} – ${fmt(endsOn)}`
    }
    return startsOn ? `From ${fmt(startsOn)}` : `Until ${fmt(endsOn!)}`
  }

  // "Season 5" -> "S5", "Shitter League 1" -> "SL1" for seasons without a logo.
  function initials(name: string) {
    const out = name
      .split(' ')
      .map((w) => (/^\d+$/.test(w) ? w : w.charAt(0)))
      .join('')
      .toUpperCase()
    return out.slice(0, 3)
  }

  function matchesLabel(s: Season) {
    if (s.match_count === 0) return null
    return s.completed_count === s.match_count
      ? String(s.match_count)
      : `${s.completed_count}/${s.match_count}`
  }

  function playoffsLabel(s: Season) {
    if (s.playoff_team_count > 0) return `Top ${s.playoff_team_count}`
    return s.has_bracket ? 'Bracket' : null
  }

  // Counts folded into the meta line on narrow screens.
  function compactCounts(s: Season) {
    const parts: string[] = []
    if (s.team_count > 0) parts.push(`${s.team_count} ${s.team_count === 1 ? 'team' : 'teams'}`)
    const m = matchesLabel(s)
    if (m) parts.push(`${m} matches`)
    const p = playoffsLabel(s)
    if (p) parts.push(p === 'Bracket' ? 'Playoff bracket' : `${p} playoffs`)
    return parts.length ? parts.join(' · ') : 'No teams yet'
  }

  function statusText(s: Season) {
    if (s.upcoming) return 'Not started'
    return 'Results not posted yet'
  }
</script>

<svelte:head><title>Events</title></svelte:head>

<PageContainer>
  <div class="page-content ev-page py-6">
    <div class="sheet ev-sheet">
      <header class="ev-head">
        <h1 class="ev-title">Events</h1>
        <p class="ev-sub">Every season, its champions, and how it played out.</p>
      </header>

      <div class="ev-bar">
        <span class="ev-bar-note">
          {#if hideExternal && externalCount > 0}
            <b>{seasons.length}</b>
            {seasons.length === 1 ? 'event' : 'events'} · {externalCount} external hidden
          {:else}
            <b>{allSeasons.length}</b>
            {allSeasons.length === 1 ? 'event' : 'events'}{externalCount > 0
              ? ` · ${externalCount} external`
              : ''}
          {/if}
        </span>
        {#if externalCount > 0}
          <ExternalEventsToggle />
        {/if}
      </div>

      <div class="ev-list">
        {#if seasons.length === 0}
          <div class="ev-empty">
            {#if allSeasons.length === 0}
              <EmptyState
                icon={Trophy}
                title="No seasons yet"
                text="Each season shows up here with its champion and runner-up."
                mark="No events"
              />
            {:else}
              <EmptyState
                size="sm"
                title="Only external events so far"
                text="Every event so far was external, and those are hidden."
              >
                {#snippet actions()}
                  <button type="button" onclick={() => (externalEvents.show = true)}
                    >Show external events</button
                  >
                {/snippet}
              </EmptyState>
            {/if}
          </div>
        {:else}
          <div class="ev-grid ev-th" aria-hidden="true">
            <div class="ev-th-season">Season</div>
            <div class="ev-th-lab"><span class="ev-dot ev-d1"></span>Champion</div>
            <div class="ev-th-lab"><span class="ev-dot ev-d2"></span>Runner-up</div>
            <div class="ev-th-lab"><span class="ev-dot ev-d3"></span>3rd</div>
            <div class="ev-th-lab"><span class="ev-dot ev-d4"></span>MVP</div>
            <div class="ev-r">Teams</div>
            <div class="ev-r">Matches</div>
            <div class="ev-r">Playoffs</div>
            <div></div>
          </div>
          <div class="ev-legend" aria-hidden="true">
            <span><span class="ev-dot ev-d1"></span>Champion</span>
            <span><span class="ev-dot ev-d2"></span>Runner-up</span>
            <span><span class="ev-dot ev-d3"></span>3rd</span>
            <span><span class="ev-dot ev-d4"></span>MVP</span>
          </div>

          {#each groups as group (group.label)}
            <div class="ev-glabel">{group.label}</div>
            {#each group.rows as season (season.id)}
              {const matches = $derived(matchesLabel(season))}
              {const playoffs = $derived(playoffsLabel(season))}
              <div class="ev-grid ev-row">
                {#if season.logo_url}
                  <img src={season.logo_url} alt="" class="ev-logo" />
                {:else}
                  <div class="ev-logo ev-logo-blank" aria-hidden="true">
                    {initials(season.name)}
                  </div>
                {/if}

                <div class="ev-main">
                  <a href={resolve(`events/${season.code}`)} class="ev-name">{season.name}</a>
                  <div class="ev-meta">
                    {formatRange(season.starts_on, season.ends_on)}<span class="ev-mcounts"
                      >{` · ${compactCounts(season)}`}</span
                    >{#if season.external}<span class="ev-ext">External</span>{/if}
                  </div>
                </div>

                {#if season.winner || season.runner_up || season.third_place || season.mvp}
                  <div class="ev-pod">
                    {#each [{ team: season.winner, cls: 'ev-d1', label: 'Champion' }, { team: season.runner_up, cls: 'ev-d2', label: 'Runner-up' }, { team: season.third_place, cls: 'ev-d3', label: 'Third' }] as place (place.label)}
                      <div class="ev-pc">
                        <span class="ev-dot {place.cls}"></span>
                        {#if place.team}
                          {#if place.team.logo_url}
                            <img src={place.team.logo_url} alt="" />
                          {/if}
                          <span class="ev-nm"
                            ><span class="sr-only">{place.label}: </span>{place.team.name}</span
                          >
                        {:else}
                          <span class="ev-nm ev-none"
                            ><span class="sr-only">{place.label}: </span>—</span
                          >
                        {/if}
                      </div>
                    {/each}
                    <div class="ev-pc">
                      <span class="ev-dot ev-d4"></span>
                      <span class={['ev-nm', { 'ev-none': !season.mvp }]}
                        ><span class="sr-only">MVP: </span>{season.mvp?.name ?? '—'}</span
                      >
                    </div>
                  </div>
                {:else}
                  <div class={['ev-status', { 'ev-status-upcoming': season.upcoming }]}>
                    {statusText(season)}
                  </div>
                {/if}

                <div class={['ev-num', { 'ev-dim': season.team_count === 0 }]}>
                  {season.team_count || '—'}
                </div>
                <div class={['ev-num', { 'ev-dim': !matches }]}>{matches ?? '—'}</div>
                <div class={['ev-num', { 'ev-dim': !playoffs }]}>{playoffs ?? '—'}</div>
                <ChevronRight size={14} class="ev-chev" aria-hidden="true" />
              </div>
            {/each}
          {/each}
        {/if}
      </div>
    </div>
  </div>
</PageContainer>

<style src="./page.css"></style>
