<!-- Sub finder: players say when they can sub; captains filter them and have the bot ask one. -->
<script lang="ts">
  import { UserPlus } from '@lucide/svelte'
  import { page } from '$app/state'
  import mapArt from '#lib/assets/img/ascent.webp'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import PageHeading from '#lib/components/PageHeading.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import AvailabilityForm from './AvailabilityForm.svelte'
  import SubList from './SubList.svelte'
  import SubTabs from './SubTabs.svelte'
  import type { PageProps } from './$types'
  import '#lib/styles/barlow.css'
  import './subs.css'

  let { data }: PageProps = $props()
  const returnTo = $derived(encodeURIComponent(page.url.pathname + page.url.search))
</script>

<svelte:head><title>Sub finder</title></svelte:head>

<PageContainer>
  <div class="feed-page subs-page" style:--map-art="url({mapArt})">
    <PageHeading
      title="Sub finder"
      subtitle="Say when you can sub, or find a sub for your next match."
      icon={UserPlus}
    />
    {#if data.viewer === 'player'}
      {#if data.subs}
        {@const { subs, limits, roster, matches, asked, teamId, sender } = data}
        <SubTabs start={page.url.searchParams.get('tab') === 'available' ? 'available' : 'find'}>
          {#snippet find()}
            <SubList {subs} {limits} {roster} {matches} alreadyAsked={asked} {teamId} {sender} />
          {/snippet}
          {#snippet available()}
            <AvailabilityForm mine={data.mine} hasDiscord={data.hasDiscord} />
          {/snippet}
        </SubTabs>
      {:else}
        <AvailabilityForm mine={data.mine} hasDiscord={data.hasDiscord} />
        <p class="hint">Only team captains and managers can see who is available.</p>
      {/if}
    {:else if data.viewer === 'restricted'}
      <EmptyState title="Your account is restricted" text="You can’t use the sub finder." />
    {:else}
      <EmptyState
        title="Log in to use the sub finder"
        text="Players can say when they can sub. Captains can find one and ask them on Discord."
      >
        {#snippet actions()}
          <a href="/auth/login?returnTo={returnTo}" class="primary" data-sveltekit-reload>Log in</a>
        {/snippet}
      </EmptyState>
    {/if}
  </div>
</PageContainer>
