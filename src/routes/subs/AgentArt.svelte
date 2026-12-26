<!-- A player's agent, or a silhouette when they have never played. -->
<script lang="ts">
  import { agentPortrait } from '#lib/agent-portraits.ts'
  import { agentIconUrl } from '#lib/icons.ts'

  let {
    agent,
    size,
  }: {
    agent: string | null
    /** `icon` in the list, `tile` for a teammate, `lead` for the sub in the lineup. */
    size: 'icon' | 'tile' | 'lead'
  } = $props()
  const icon = $derived(size === 'icon' ? agentIconUrl(agent) : null)
  const portrait = $derived(size === 'icon' ? null : agentPortrait(agent))
</script>

{#if icon}
  <img class="art" loading="lazy" src={icon} alt="" width="96" height="96" />
{:else if portrait && size === 'lead'}
  <img class="art" fetchpriority="high" src={portrait.large} alt="" width="600" height="645" />
{:else if portrait}
  <!-- On phones the tiles are about 140px wide. 100px has 3x screens take the small file too. -->
  <img
    class="art"
    sizes="(max-width: 640px) 100px, 450px"
    srcset="{portrait.small} 320w, {portrait.large} 600w"
    src={portrait.large}
    alt=""
    width="600"
    height="645"
  />
{:else}
  <svg class="art nobody" viewBox="0 0 120 129" fill="currentColor" aria-hidden="true">
    <circle cx="60" cy="36" r="21" />
    <path d="M10 129c0-42 20-62 50-62s50 20 50 62z" />
  </svg>
{/if}
