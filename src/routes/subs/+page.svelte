<!-- Sub finder: players without a team list themselves; captains find one to sign as their sub. -->
<script lang="ts">
  import { UserPlus } from '@lucide/svelte'
  import { resolve } from '$app/paths'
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
      subtitle="Find a substitute to sign, or list yourself for teams to find."
      icon={UserPlus}
    />
    {#if data.viewer === 'player'}
      {#if data.subs}
        {const subs = $derived(data.subs)}
        {const { limits, roster, asked, teamId, sender } = $derived(data)}
        {#snippet find()}
          <SubList {subs} {limits} {roster} alreadyAsked={asked} {teamId} {sender} />
        {/snippet}
        {#if data.signedTo}
          {@render find()}
        {:else}
          <SubTabs
            {find}
            start={page.url.searchParams.get('tab') === 'available' ? 'available' : 'find'}
          >
            {#snippet available()}
              <AvailabilityForm mine={data.mine} hasDiscord={data.hasDiscord} />
            {/snippet}
          </SubTabs>
        {/if}
      {:else if data.signedTo}
        <EmptyState
          title="You’re on {data.signedTo.name}"
          text="Only players without a team can be listed. Your captain or manager can find a sub here."
        >
          {#snippet actions()}
            <a href={resolve('/teams/[id]', { id: data.signedTo!.id })} class="primary">Your team</a
            >
          {/snippet}
        </EmptyState>
      {:else}
        <AvailabilityForm mine={data.mine} hasDiscord={data.hasDiscord} />
        <p class="hint">Only team captains and managers can see who is listed.</p>
      {/if}
    {:else if data.viewer === 'restricted'}
      <EmptyState title="Your account is restricted" text="You can’t use the sub finder." />
    {:else}
      <EmptyState
        title="Log in to use the sub finder"
        text="Players without a team can list themselves. Captains can find one to sign as their sub."
      >
        {#snippet actions()}
          <a href="/auth/login?returnTo={returnTo}" class="primary" data-sveltekit-reload>Log in</a>
        {/snippet}
      </EmptyState>
    {/if}
  </div>
</PageContainer>
