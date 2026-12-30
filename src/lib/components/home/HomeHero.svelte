<script lang="ts">
  import { resolve } from '$app/paths'
  import {
    ArrowRight,
    Radio,
    Target,
    Trophy,
    ClipboardList,
    BookOpen,
    Calculator,
    HelpCircle,
  } from '@lucide/svelte'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import MatchOdds from '#lib/components/MatchOdds.svelte'
  import type { MatchOdds as Odds } from '#lib/predictions.ts'
  import MapBackdrop from '#lib/components/MapBackdrop.svelte'
  import TeamSeed from '#lib/components/TeamSeed.svelte'
  import tcRivalsLogo from '#lib/assets/img/tcrivals.webp'
  import { localDateKey, seasonPhaseLabel, type SeasonSchedule } from '#lib/seasons/schedule.ts'

  type HeroTeam = { id: string; name: string; tag: string | null; logo_url: string | null } | null
  type HeroMatch = {
    id: string
    status: string
    best_of: number
    scheduled_at: string | null
    team_a_score: number | null
    team_b_score: number | null
    team_a: HeroTeam
    team_b: HeroTeam
    streams?: Array<{ stream_url: string | null }>
    /** The map in the background. */
    map?: string | null
  }

  interface Props {
    season: {
      id: string
      code: string
      name: string
      startsOn: string | null
      endsOn: string | null
      logoUrl: string | null
      schedule: SeasonSchedule
    } | null
    /** The next tournament, when it takes signups while another season is active. */
    upcomingSignup: {
      id: string
      code: string
      name: string
      startsOn: string | null
      logoUrl: string | null
    } | null
    /** Signups for the active season itself, which never close mid-season. */
    signupsOpen: boolean
    /** The signup hero links to the rulebook only once it's published. */
    rulebookPublished: boolean
    faqPublished: boolean
    /** The team calculator is open: the signup hero turns into the season-info hero. */
    calculatorOpen: boolean
    hasActivePickem: boolean
    featured: HeroMatch | null
    featuredKind: 'live' | 'next' | 'result'
    /** How members predict the featured match, until it is played. */
    odds?: Odds
    seeds: Record<string, number>
    stats: { teams: number; players: number; matchesPlayed: number }
    now: number
  }

  let {
    season,
    upcomingSignup,
    signupsOpen,
    rulebookPublished,
    faqPublished,
    calculatorOpen,
    hasActivePickem,
    featured,
    featuredKind,
    odds,
    seeds,
    stats,
    now,
  }: Props = $props()

  /** "Week 3", "Play-ins", "Playoffs"… from the stage dates set in admin. */
  const phaseLabel = $derived(
    season
      ? seasonPhaseLabel(
          season.schedule,
          { startsOn: season.startsOn, endsOn: season.endsOn },
          localDateKey(new Date(now))
        )
      : null
  )

  /** A season other than the active one taking signups — the next season. */
  const nextSeasonSignups = $derived(upcomingSignup)

  const streamUrl = $derived(
    featuredKind === 'live'
      ? (featured?.streams?.find((s) => s.stream_url)?.stream_url ?? null)
      : null
  )

  /** Scores don't update live, so a live match reads "vs" until a map is won. */
  const showScore = $derived(
    featuredKind === 'result' ||
      (featuredKind === 'live' && Boolean(featured?.team_a_score || featured?.team_b_score))
  )

  /** A live match takes over the headline only when there is a stream to send people to. */
  const mode = $derived<'live' | 'signups' | 'season' | 'offseason'>(
    streamUrl ? 'live' : nextSeasonSignups ? 'signups' : season ? 'season' : 'offseason'
  )

  /** Left out when the main button already goes to signups. */
  const showSignupsButton = $derived(signupsOpen && (mode !== 'signups' || calculatorOpen))

  function countdown(iso: string | null): string | null {
    if (!iso) return null
    const ms = Date.parse(iso) - now
    if (ms <= 0) return 'Starting now'
    const mins = Math.floor(ms / 60_000)
    const days = Math.floor(mins / 1440)
    const hours = Math.floor((mins % 1440) / 60)
    if (days > 0) return `in ${days}d ${hours}h`
    if (hours > 0) return `in ${hours}h ${mins % 60}m`
    return `in ${Math.max(1, mins)}m`
  }

  function formatWhen(iso: string | null) {
    if (!iso) return 'Date TBD'
    return new Date(iso).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    })
  }

  /** A `YYYY-MM-DD` date as "Nov 2", read as a calendar day. */
  function formatDay(dateKey: string) {
    return new Date(`${dateKey}T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    })
  }

  function seedOf(team: HeroTeam) {
    return team ? (seeds[team.id] ?? null) : null
  }
</script>

{#snippet signupsButton()}
  {#if showSignupsButton}
    <a href={resolve('/signup')} class="btn btn-ghost">
      <ClipboardList size={16} /> Signups open
    </a>
  {/if}
{/snippet}

<section class="hero" aria-labelledby="hero-title">
  <div class="hero-inner">
    <div class="hero-copy">
      <!-- During signups the hero is about the upcoming tournament, not the active one. -->
      {#if mode === 'signups' && nextSeasonSignups?.logoUrl}
        <img
          src={nextSeasonSignups.logoUrl}
          alt="{nextSeasonSignups.name} logo"
          fetchpriority="high"
          class="hero-logo hero-logo-season"
        />
      {:else if mode !== 'signups' && season?.logoUrl}
        <img
          src={season.logoUrl}
          alt="{season.name} logo"
          fetchpriority="high"
          class="hero-logo hero-logo-season"
        />
      {:else}
        <img
          src={tcRivalsLogo}
          alt="Rivals"
          width="480"
          height="420"
          fetchpriority="high"
          class="hero-logo"
        />
      {/if}

      <div class="hero-eyebrow">
        {#if mode === 'live'}
          <span class="live-pill"><span class="live-dot"></span>Live now</span>
        {/if}
        {#if mode === 'signups' && nextSeasonSignups}
          <span>{nextSeasonSignups.name}</span>
          {#if nextSeasonSignups.startsOn}
            <span class="eyebrow-sep">·</span>
            <span class="phase-chip">Starts {formatDay(nextSeasonSignups.startsOn)}</span>
          {:else if !showSignupsButton}
            <span class="eyebrow-sep">·</span>
            <span class="phase-chip">Signups open</span>
          {/if}
        {:else if season}
          <span>{season.name}</span>
          <span class="eyebrow-sep">·</span>
          {#if phaseLabel}
            <span class="phase-chip">{phaseLabel}</span>
          {:else}
            <!-- Stays visible until stage dates are set in Admin → Seasons. -->
            <span class="week-placeholder" title="Set stage dates in Admin → Seasons">
              Week TBD
            </span>
          {/if}
        {:else}
          <span>NA community Valorant league</span>
        {/if}
      </div>

      <h1 id="hero-title" class="hero-title">
        {#if mode === 'live'}
          {featured?.team_a?.name ?? 'TBD'} <span class="title-vs">vs</span>
          {featured?.team_b?.name ?? 'TBD'}
        {:else if mode === 'signups' && calculatorOpen}
          {nextSeasonSignups?.name} info is out
        {:else if mode === 'signups'}
          {nextSeasonSignups?.name} signups are open
        {:else if mode === 'season'}
          The race for {season?.name} is on
        {:else}
          Rivals
        {/if}
      </h1>

      <p class="hero-lede">
        {#if mode === 'live'}
          A match is underway right now. Catch it live on stream.
        {:else if mode === 'signups' && calculatorOpen}
          Read the rules, check the FAQ, and build a starting five that fits the cap.
        {:else if mode === 'signups'}
          Get on the list for the next season before rosters are built.
        {:else if mode === 'season'}
          Matches, live stats, and standings all season long.
        {:else}
          An NA community Valorant league. Between seasons — join the Discord to hear when the next
          one starts.
        {/if}
      </p>

      <div class="hero-actions">
        {#if mode === 'live' && featured}
          <a href={streamUrl} target="_blank" rel="noopener noreferrer" class="btn btn-primary">
            <Radio size={17} /> Watch live
          </a>
          <a href={resolve(`matches/${featured.id}`)} class="btn btn-ghost">
            Match page <ArrowRight size={16} />
          </a>
        {:else if mode === 'signups' && calculatorOpen}
          <a href={resolve('/team-balance')} class="btn btn-primary">
            <Calculator size={17} /> Team calculator
          </a>
          {@render signupsButton()}
          {#if rulebookPublished}
            <a href={resolve('/rulebook')} class="btn btn-ghost"><BookOpen size={16} /> Rulebook</a>
          {/if}
          {#if faqPublished}
            <a href={resolve('/faq')} class="btn btn-ghost"><HelpCircle size={16} /> FAQ</a>
          {/if}
        {:else if mode === 'signups'}
          <a href={resolve('/signup')} class="btn btn-primary">
            <ClipboardList size={17} /> Sign up
          </a>
          {#if rulebookPublished}
            <a href={resolve('/rulebook')} class="btn btn-ghost"><BookOpen size={16} /> Rulebook</a>
          {/if}
        {:else if mode === 'season'}
          <a href={resolve('/leaderboard')} class="btn btn-primary">
            <Trophy size={17} /> Standings
          </a>
          <a href={resolve('/matches')} class="btn btn-ghost">
            Full schedule <ArrowRight size={16} />
          </a>
        {:else}
          <a
            href="https://discord.gg/JpTYg2662C"
            target="_blank"
            rel="noopener noreferrer"
            class="btn btn-primary"
          >
            <DiscordIcon size={18} /> Join the Discord
          </a>
          <a href={resolve('/events')} class="btn btn-ghost">
            Past seasons <ArrowRight size={16} />
          </a>
        {/if}
        {#if mode !== 'signups'}
          {@render signupsButton()}
        {/if}
        <!-- Phones only: a button like the rest. Wider screens show the chip below. -->
        {#if hasActivePickem}
          <a href={resolve('/pickems')} class="btn btn-ghost btn-pickem">
            <Target size={16} /> Predictions
          </a>
        {/if}
      </div>

      {#if hasActivePickem}
        <a href={resolve('/pickems')} class="chip chip-pickem">
          <Target size={14} /> Predictions are open
        </a>
      {/if}
    </div>

    {#if featured}
      <a
        href={resolve(`matches/${featured.id}`)}
        class="feature-card"
        class:feature-live={featuredKind === 'live'}
      >
        <MapBackdrop map={featured.map} />
        <div class="feature-head">
          {#if featuredKind === 'live'}
            <span class="live-pill"><span class="live-dot"></span>Live</span>
          {:else if featuredKind === 'next'}
            <span class="feature-label">Up next</span>
            <span class="feature-countdown">{countdown(featured.scheduled_at) ?? 'TBD'}</span>
          {:else}
            <span class="feature-label">Latest result</span>
          {/if}
        </div>

        <div class="feature-teams">
          {#each [featured.team_a, featured.team_b] as team, i (i)}
            <span class="feature-team">
              {#if team?.logo_url}
                <img src={team.logo_url} alt="" class="feature-logo" />
              {:else}
                <span class="feature-logo feature-logo-blank"></span>
              {/if}
              <strong class="feature-name">
                <span class="name-full">{team?.name ?? 'TBD'}</span>
                <span class="name-short">{team?.tag || team?.name || 'TBD'}</span>
              </strong>
              <TeamSeed seed={seedOf(team)} label="Leaderboard rank" />
            </span>
            {#if i === 0}
              <span class="feature-vs">
                {#if showScore}
                  {@const a = featured.team_a_score ?? 0}
                  {@const b = featured.team_b_score ?? 0}
                  <span class="feature-score">
                    <span class:feature-score-win={a > b}>{a}</span><span class="feature-score-sep">
                      –
                    </span><span class:feature-score-win={b > a}>{b}</span>
                  </span>
                {:else}
                  vs
                {/if}
              </span>
            {/if}
          {/each}
        </div>

        {#if odds?.players && featuredKind !== 'result'}
          <div class="feature-odds">
            <MatchOdds {odds} teamA={featured.team_a} teamB={featured.team_b} />
          </div>
        {/if}

        <div class="feature-meta">
          <span>BO{featured.best_of}</span>
          <span class="eyebrow-sep">·</span>
          <span>{formatWhen(featured.scheduled_at)}</span>
        </div>
      </a>
    {/if}
  </div>

  <!-- Stats describe the active season, so they step aside while the hero is
       promoting the next one. -->
  {#if season && mode !== 'signups'}
    <dl class="hero-stats">
      <div>
        <dt>Teams</dt>
        <dd>{stats.teams}</dd>
      </div>
      <div>
        <dt>Players</dt>
        <dd>{stats.players}</dd>
      </div>
      <div>
        <dt>Matches played</dt>
        <dd>{stats.matchesPlayed}</dd>
      </div>
    </dl>
  {/if}
</section>

<style src="./HomeHero.css"></style>
