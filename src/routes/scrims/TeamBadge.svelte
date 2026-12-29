<script lang="ts">
  import type { Team } from '#lib/scrims/rules.ts'
  let { team, size = 32 }: { team: Team; size?: number } = $props()
  let failedLogo = $state<string | null>(null)
</script>

{#if team.logo_url && team.logo_url !== failedLogo}
  <img
    src={team.logo_url}
    alt=""
    width={size}
    height={size}
    class="tb"
    onerror={() => (failedLogo = team.logo_url)}
  />
{:else}
  <span
    class="tb tb-blank"
    style:width="{size}px"
    style:height="{size}px"
    style:font-size={size < 24 ? '0.5rem' : null}
    data-tag={(team.tag ?? team.name).slice(0, 3)}
    aria-hidden="true"
  ></span>
{/if}

<style>
  .tb {
    flex: none;
    border-radius: 0;
    object-fit: contain;
  }
  .tb-blank {
    display: grid;
    place-items: center;
    background: var(--tertiary-background);
    font-size: var(--fs-micro);
    font-weight: 700;
    color: var(--heading);
  }
  /* Drawn as generated content so it never leaks into a parent control's accessible name. */
  .tb-blank::before {
    content: attr(data-tag);
  }
</style>
