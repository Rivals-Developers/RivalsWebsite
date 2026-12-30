<script lang="ts">
  import { untrack } from 'svelte'

  import { page } from '$app/state'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import { STAGE_LABELS, type StageKey } from '#lib/seasons/stage-brackets.ts'
  import PickemDisplay from './PickemDisplay.svelte'
  import StageDisplay from './StageDisplay.svelte'
  import Predictions from './Predictions.svelte'
  import { PredictionBook } from './prediction-book.svelte.ts'
  import { RollingPicks } from './rolling-picks.svelte.ts'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  const hasBoth = $derived(Boolean(data.playoffs && (data.weekly || data.rolling)))

  // One copy of the viewer's stage picks, whichever bracket they are made on.
  const picks = untrack(() =>
    data.rolling ? new RollingPicks(data.season.id, data.rolling.myPicks) : null
  )

  const book = untrack(() =>
    data.rolling
      ? new PredictionBook(data.season.id, data.rolling.myPredictions, data.rolling.pools)
      : null
  )

  type View = 'weekly' | StageKey | 'playoffs'
  const stages = $derived(data.stages?.brackets ?? [])
  /** Everything on the menu, in playing order. */
  const views = $derived<Array<{ key: View; label: string }>>([
    ...(data.weekly || data.rolling
      ? [{ key: 'weekly' as const, label: data.rolling ? 'Predictions' : 'Weekly' }]
      : []),
    ...stages.map((s) => ({ key: s.key, label: STAGE_LABELS[s.key] })),
    ...(data.playoffs ? [{ key: 'playoffs' as const, label: 'Playoffs' }] : []),
  ])
  const hasMenu = $derived(views.length > 1)

  // `?view=` picks the display; otherwise the one taking picks.
  const defaultView = $derived<View>(
    data.defaultView === 'matchups'
      ? 'weekly'
      : data.defaultView === 'bracket'
        ? 'playoffs'
        : data.defaultView
  )
  let chosen = $state<string | null>(untrack(() => page.url.searchParams.get('view')))
  const activeView = $derived<View>(views.find((v) => v.key === chosen)?.key ?? defaultView)
  const activeStage = $derived(stages.find((s) => s.key === activeView) ?? null)

  function show(next: View) {
    chosen = next
    // Keep the choice in the URL (shareable, survives reload) without a navigation.
    const url = new URL(window.location.href)
    url.searchParams.set('view', next)
    window.history.replaceState(window.history.state, '', url)
  }

  function headingFor(title: string | undefined) {
    return hasMenu ? "Pick'em" : title || "Pick'em"
  }
</script>

<PageContainer class="pickem-page">
  <!-- Both stay mounted so unsaved picks survive switching displays. -->
  {#if data.playoffs}
    <div hidden={activeView !== 'playoffs'}>
      <PickemDisplay
        display={data.playoffs}
        season={data.season}
        heading={headingFor(data.playoffs.event.title)}
        seasonBoard={data.seasonBoard}
        seasonChampionId={data.seasonChampionId}
        me={data.me}
        combined={hasBoth}
        stagePicks={Boolean(data.rolling)}
        tabs={hasMenu ? displayTabs : undefined}
      />
    </div>
  {/if}
  {#if data.weekly}
    <div hidden={activeView !== 'weekly'}>
      <PickemDisplay
        display={data.weekly}
        season={data.season}
        heading={headingFor(data.weekly.event.title)}
        seasonBoard={data.seasonBoard}
        seasonChampionId={data.seasonChampionId}
        me={data.me}
        combined={hasBoth}
        tabs={hasMenu ? displayTabs : undefined}
      />
    </div>
  {/if}
  {#if activeStage && data.stages}
    <StageDisplay
      stage={activeStage}
      brackets={data.stages.brackets}
      teams={data.stages.teams}
      season={data.season}
      heading={headingFor(undefined)}
      rolling={data.rolling}
      {picks}
      tabs={hasMenu ? displayTabs : undefined}
    />
  {/if}
  {#if data.rolling && book}
    <div hidden={activeView !== 'weekly'}>
      <Predictions
        display={data.rolling}
        season={data.season}
        heading={data.rolling.event.title || 'Predictions'}
        me={data.me}
        {book}
        tabs={hasMenu ? displayTabs : undefined}
      />
    </div>
  {/if}
</PageContainer>

{#snippet displayTabs()}
  <div class="pk-tabs" role="tablist" aria-label="Pick'em displays">
    {#each views as { key, label } (key)}
      <button
        type="button"
        role="tab"
        class={['pk-tab', { 'pk-tab-on': activeView === key }]}
        aria-selected={activeView === key}
        onclick={() => show(key)}
      >
        {label}
      </button>
    {/each}
  </div>
{/snippet}

<style src="./page.css"></style>
