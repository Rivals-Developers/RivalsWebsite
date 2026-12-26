<script lang="ts">
  import './layout.css'
  import { page } from '$app/state'
  import favicon from '#lib/assets/rivals_logo_small.webp'
  import siteFont from '#lib/assets/fonts/Nippo.woff2'
  import Header from '#lib/components/Header.svelte'
  import BugReportButton from '#lib/components/BugReportButton.svelte'
  import PageLoading from '#lib/components/PageLoading.svelte'
  import SocialMeta from '#lib/components/SocialMeta.svelte'
  import { user, isLoading } from '#lib/stores/auth.ts'
  import { externalEvents } from '#lib/stores/external-events.svelte.ts'
  import { compareTray } from '#lib/stores/search.svelte.ts'
  import { onMount } from 'svelte'
  import { rememberTimeZone } from '#lib/time-zone.ts'
  import { restoreViewer } from '#lib/restore-viewer.ts'
  import { trackVercelObservability } from '#lib/vercel-observability.svelte.ts'

  trackVercelObservability()

  let { children, data } = $props()

  // After hydration, so the first client render matches the server's (hidden).
  onMount(() => {
    externalEvents.load()
    compareTray.load()
    // So the next server render shows dates in this browser's time zone.
    rememberTimeZone()
    restoreViewer(
      () => Boolean(data.user),
      () => data.user?.role === 'admin'
    )
  })

  // Initialize user store from server session data
  $effect(() => {
    if (data.user) {
      user.set(data.user)
    }
    isLoading.set(false)
  })
</script>

<svelte:head>
  <link rel="icon" href={favicon} />
  <link rel="preload" href={siteFont} as="font" type="font/woff2" crossorigin="anonymous" />
</svelte:head>
<SocialMeta />

<div class="flex min-h-screen flex-col">
  <Header />
  <main class="site-main flex-1">
    <PageLoading>
      {@render children()}
    </PageLoading>
  </main>
</div>

<BugReportButton signedIn={Boolean(data.user)} inline={page.route.id === '/dev/veto-demo'} />
