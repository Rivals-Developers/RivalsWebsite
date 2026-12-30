<script lang="ts" module>
  import { STAGE_LABELS, type StageTabKey } from '#lib/seasons/stage-brackets.ts'

  /** The brackets, plus the group standings once playoffs are live. */
  export type LeaderboardTabKey = 'regular' | StageTabKey

  export const TAB_LABELS: Record<LeaderboardTabKey, string> = {
    regular: 'Regular season',
    ...STAGE_LABELS,
  }
</script>

<script lang="ts">
  interface Props {
    /** The stages with something to show, in playing order. */
    stages: LeaderboardTabKey[]
    active: LeaderboardTabKey
    onSelect: (stage: LeaderboardTabKey) => void
  }

  let { stages, active, onSelect }: Props = $props()

  function select(stage: LeaderboardTabKey) {
    onSelect(stage)
    // Keep the choice in the URL (shareable, survives reload) without a navigation.
    const url = new URL(window.location.href)
    url.searchParams.set('stage', stage)
    window.history.replaceState(window.history.state, '', url)
  }
</script>

<!-- One stage needs no switch: its name is already the section title. -->
{#if stages.length > 1}
  <div class="stage-switch" role="group" aria-label="Stage">
    {#each stages as stage (stage)}
      <button
        type="button"
        class={{ on: stage === active }}
        aria-pressed={stage === active}
        onclick={() => select(stage)}
      >
        {TAB_LABELS[stage]}
      </button>
    {/each}
  </div>
{/if}

<style>
  /* The pick'em page's tabs, wrapping so no stage is ever hidden off the edge. */
  .stage-switch {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2xs);
    margin-bottom: 0.75rem;
  }

  button {
    min-height: 2.75rem;
    padding: 0 0.75rem;
    font-size: var(--fs-small);
    font-weight: 700;
    color: rgba(255, 255, 255, 0.55);
    cursor: pointer;
  }

  button:hover {
    color: rgba(255, 255, 255, 0.85);
  }

  button.on {
    color: var(--text);
    background: var(--accent);
  }

  button:focus-visible {
    outline: 2px solid rgba(255, 255, 255, 0.5);
    outline-offset: 1px;
  }
</style>
