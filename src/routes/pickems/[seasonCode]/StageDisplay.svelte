<script lang="ts">
  import type { Snippet } from 'svelte'

  import StageBracket from '#lib/components/StageBracket.svelte'
  import { STAGE_LABELS, stageSlots, type StageBracketData } from '#lib/seasons/stage-brackets.ts'
  import type { PickemTeam } from '#lib/pickems.ts'
  import type { PageData } from './$types'

  interface Props {
    stage: StageBracketData
    teams: Record<string, PickemTeam>
    season: PageData['season']
    heading: string
    /** The menu of the season's pick'ems and stages, docked under the header. */
    tabs?: Snippet
  }

  let { stage, teams, season, heading, tabs }: Props = $props()

  const slots = $derived(stageSlots(stage))
  const decided = $derived(slots.filter((s) => s.winnerId).length)
</script>

<!-- One Swiss, LCQ or Grudge Match bracket, in the same sheet as the playoff bracket. -->
<div class="page-content stage-wrap">
  <div class="sheet">
    <header class="head">
      <div class="min-w-0">
        <p class="eyebrow">{season.name}</p>
        <h1 class="title">{heading}</h1>
        <p class="meta">{decided} of {slots.length} series decided</p>
      </div>
      <span class="status">Picks aren't open yet</span>
    </header>

    {@render tabs?.()}

    <section class="sheet-section" aria-labelledby="stage-title">
      <div class="sheet-head">
        <h2 class="sheet-title" id="stage-title">{STAGE_LABELS[stage.key]}</h2>
        <span class="sheet-note">{stage.note}</span>
      </div>
      <div class="sheet-body">
        <!-- Keyed so each stage starts scrolled to its first round. -->
        {#key stage.key}
          <StageBracket {stage} {teams} />
        {/key}
      </div>
    </section>
  </div>
</div>

<style>
  /* The header of PickemDisplay.css, so switching displays doesn't move the page. */
  .stage-wrap {
    max-width: 75rem;
    margin: 0 auto;
    padding: 1.5rem 0 2.5rem;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--sp-lg);
    padding: 1.5rem 1.5rem 1.125rem;
  }

  .eyebrow {
    margin: 0;
    font-size: var(--fs-label);
    line-height: 1.35;
    font-weight: 700;
    color: var(--accent-text);
  }

  .title {
    margin: 0.375rem 0 0;
    font-size: var(--fs-figure);
    line-height: 1.05;
    font-weight: 700;
    color: var(--text);
  }

  .meta {
    margin: 0.5rem 0 0;
    font-size: var(--fs-small);
    color: rgba(255, 255, 255, 0.66);
  }

  .status {
    font-size: var(--fs-small);
    color: rgba(255, 255, 255, 0.6);
  }

  @media (max-width: 900px) {
    .stage-wrap {
      padding-top: 1rem;
    }

    .head {
      padding: 1.125rem 0.875rem 0.875rem;
    }

    .title {
      font-size: var(--fs-heading);
    }
  }
</style>
