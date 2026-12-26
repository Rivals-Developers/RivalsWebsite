<script lang="ts">
  import { navigating, page } from '$app/state'
  import type { Snippet } from 'svelte'
  import PageSkeleton from './PageSkeleton.svelte'

  let { children }: { children: Snippet } = $props()

  /** Pages that arrive sooner than this never show the skeleton. */
  const DELAY_MS = 200

  // A new query on the same page (a filter, a tab) keeps the page up.
  const loading = $derived(
    navigating.to !== null &&
      navigating.type !== 'leave' &&
      navigating.to.url.pathname !== page.url.pathname
  )

  let delayPassed = $state(false)
  $effect(() => {
    if (!loading) return
    const timer = setTimeout(() => (delayPassed = true), DELAY_MS)
    return () => {
      clearTimeout(timer)
      delayPassed = false
    }
  })

  const showSkeleton = $derived(loading && delayPassed)
</script>

<!-- Hidden rather than removed, so a cancelled click brings the page back as it was. -->
<div class={{ 'old-page-hidden': showSkeleton }}>
  {@render children()}
</div>

{#if showSkeleton}
  <PageSkeleton routeId={navigating.to?.route.id ?? null} />
{/if}

<style>
  .old-page-hidden {
    visibility: hidden;
  }
</style>
