<script lang="ts">
  import type { Snippet } from 'svelte'
  import type { ComponentType } from 'svelte'

  interface Props {
    title: string
    subtitle?: string
    icon?: ComponentType
    actions?: Snippet
    /** Inline beside the title, e.g. a help button. */
    titleAside?: Snippet
  }

  let { title, subtitle, icon: Icon, actions, titleAside }: Props = $props()
</script>

<div class="page-header">
  <div class="flex items-center gap-3">
    {#if Icon}
      <Icon size={32} style="color: var(--accent-text); flex-shrink: 0;" />
    {/if}
    <div class="min-w-0">
      {#if titleAside}
        <div class="heading-title-row">
          <h1 class="heading-title">{title}</h1>
          {@render titleAside()}
        </div>
      {:else}
        <h1 class="heading-title">{title}</h1>
      {/if}
      {#if subtitle}
        <p class="heading-subtitle">{subtitle}</p>
      {/if}
    </div>
  </div>
  {#if actions}
    <div class="flex-shrink-0">
      {@render actions()}
    </div>
  {/if}
</div>

<style src="./PageHeading.css"></style>
