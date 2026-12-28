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
  import SeasonNumbers from '#lib/components/home/SeasonNumbers.svelte'
  import MapBackdrop from '#lib/components/MapBackdrop.svelte'
  import TeamSeed from '#lib/components/TeamSeed.svelte'
  import tcRivalsLogo from '#lib/assets/img/tcrivals.webp'
  import { localDateKey, seasonPhaseLabel, type SeasonSchedule } from '#lib/seasons/schedule.ts'

  type HeroTeam = { id: string; name: string; logo_url: string | null } | null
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
    /** The featured match is the hero, instead of a card beside the season copy. */
    leadWithMatch: boolean
    seeds: Record<string, number>
    logos: string[]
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
    leadWithMatch,
    seeds,
    logos,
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

  const mode = $derived<'match' | 'signups' | 'season' | 'offseason'>(
    leadWithMatch && featured
      ? 'match'
      : nextSeasonSignups
        ? 'signups'
        : season
          ? 'season'
          : 'offseason'
  )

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

{#snippet weekPlaceholder()}
  <!-- Stays visible until stage dates are set in Admin → Seasons. -->
  <span class="week-placeholder" title="Set stage dates in Admin → Seasons">Week TBD</span>
{/snippet}

{#snippet teams(match: HeroMatch)}
  {#each [match.team_a, match.team_b] as team, i (i)}
    <span class="feature-team">
      {#if team?.logo_url}
        <img src={team.logo_url} alt="" class="feature-logo" />
      {:else}
        <span class="feature-logo feature-logo-blank"></span>
      {/if}
      <strong class="feature-name">{team?.name ?? 'TBD'}</strong>
      <TeamSeed seed={seedOf(team)} label="Leaderboard rank" />
    </span>
    {#if i === 0}
      <span class="feature-vs">
        {#if showScore}
          {@const a = match.team_a_score ?? 0}
          {@const b = match.team_b_score ?? 0}
          <span class="feature-score">
            <span class:feature-score-win={a > b}>{a}</span><span class="feature-score-sep">–</span
            ><span class:feature-score-win={b > a}>{b}</span>
          </span>
        {:else}
          vs
        {/if}
      </span>
    {/if}
  {/each}
{/snippet}

{#snippet chips()}
  {#if hasActivePickem}
    <a href={resolve('/pickems')} class="chip chip-pickem">
      <Target size={14} /> Pick'ems are open
    </a>
  {/if}
  {#if signupsOpen && (mode !== 'signups' || calculatorOpen)}
    <a href={resolve('/signup')} class="chip">
      <ClipboardList size={14} /> Signups open
    </a>
  {/if}
{/snippet}

{#if mode === 'match' && featured}
  <div class="poster-frame">
    <section class="hero poster" aria-labelledby="hero-title">
      <div class="poster-top">
        <img
          src={season?.logoUrl ?? tcRivalsLogo}
          alt="{season?.name ?? 'Rivals'} logo"
          fetchpriority="high"
          class="poster-logo"
        />
        <div class="hero-eyebrow">
          <span>{season?.name ?? 'NA community Valorant league'}</span>
          {#if phaseLabel}
            <span class="phase-chip">{phaseLabel}</span>
          {:else if season}
            {@render weekPlaceholder()}
          {/if}
        </div>
      </div>

      <div class="poster-when">
        {#if featuredKind === 'live'}
          <span class="live-pill"><span class="live-dot"></span>Live now</span>
        {:else}
          <span class="feature-label">{featuredKind === 'next' ? 'Up next' : 'Latest result'}</span>
        {/if}
        <!-- A live match has started, so only its length still matters. -->
        <span>
          {featuredKind === 'live'
            ? `BO${featured.best_of}`
            : `BO${featured.best_of} · ${formatWhen(featured.scheduled_at)}`}
        </span>
        {#if featuredKind === 'next' && featured.scheduled_at}
          <span class="feature-countdown">{countdown(featured.scheduled_at)}</span>
        {/if}
      </div>

      <div class="poster-stage">
        <MapBackdrop map={featured.map} />
        <h1 id="hero-title" class="feature-teams">{@render teams(featured)}</h1>

        <div class="hero-actions">
          {#if streamUrl}
            <a href={streamUrl} target="_blank" rel="noopener noreferrer" class="btn btn-primary">
              <Radio size={17} /> Watch live
            </a>
          {/if}
          <a
            href={resolve(`matches/${featured.id}`)}
            class="btn"
            class:btn-primary={!streamUrl}
            class:btn-ghost={streamUrl}
          >
            Match page <ArrowRight size={16} />
          </a>
        </div>
      </div>
    </section>
    <!-- In the poster's top corner on wide screens, under it on narrow ones. -->
    <div class="hero-chips">{@render chips()}</div>
  </div>
{:else}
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
          {#if mode === 'signups' && nextSeasonSignups}
            <span>{nextSeasonSignups.name}</span>
            <span class="eyebrow-sep">·</span>
            <span class="phase-chip">
              {nextSeasonSignups.startsOn
                ? `Starts ${formatDay(nextSeasonSignups.startsOn)}`
                : 'Signups open'}
            </span>
          {:else if season}
            <span>{season.name}</span>
            <span class="eyebrow-sep">·</span>
            {#if phaseLabel}
              <span class="phase-chip">{phaseLabel}</span>
            {:else}
              {@render weekPlaceholder()}
            {/if}
          {:else}
            <span>NA community Valorant league</span>
          {/if}
        </div>

        <h1 id="hero-title" class="hero-title">
          {#if mode === 'signups' && calculatorOpen}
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
          {#if mode === 'signups' && calculatorOpen}
            Read the rules, check the FAQ, and build a starting five that fits the cap.
          {:else if mode === 'signups'}
            Get on the list for the next season before rosters are built.
          {:else if mode === 'season'}
            Matches, live stats, and standings all season long.
          {:else}
            An NA community Valorant league. Between seasons — join the Discord to hear when the
            next one starts.
          {/if}
        </p>

        <div class="hero-actions">
          {#if mode === 'signups' && calculatorOpen}
            <a href={resolve('/team-balance')} class="btn btn-primary">
              <Calculator size={17} /> Team calculator
            </a>
            {#if rulebookPublished}
              <a href={resolve('/rulebook')} class="btn btn-ghost"
                ><BookOpen size={16} /> Rulebook</a
              >
            {/if}
            {#if faqPublished}
              <a href={resolve('/faq')} class="btn btn-ghost"><HelpCircle size={16} /> FAQ</a>
            {/if}
          {:else if mode === 'signups'}
            <a href={resolve('/signup')} class="btn btn-primary">
              <ClipboardList size={17} /> Sign up
            </a>
            {#if rulebookPublished}
              <a href={resolve('/rulebook')} class="btn btn-ghost"
                ><BookOpen size={16} /> Rulebook</a
              >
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
        </div>

        <div class="hero-chips">
          {@render chips()}
        </div>
      </div>

      {#if featured}
        <a
          href={resolve(`matches/${featured.id}`)}
          class="feature-card"
          class:feature-live={featuredKind === 'live'}
        >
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

          <div class="feature-teams">{@render teams(featured)}</div>

          <div class="feature-meta">
            <span>BO{featured.best_of}</span>
            <span class="eyebrow-sep">·</span>
            <span>{formatWhen(featured.scheduled_at)}</span>
          </div>
        </a>
      {/if}
    </div>

    <!-- Stats and team logos describe the active season, so they step aside while
       the hero is promoting the next one. -->
    {#if season && mode !== 'signups'}
      <div class="hero-numbers"><SeasonNumbers {stats} {logos} /></div>
    {/if}
  </section>
{/if}

<style src="./HomeHero.css"></style>
