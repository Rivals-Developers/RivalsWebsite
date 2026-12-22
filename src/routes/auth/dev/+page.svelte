<script lang="ts">
  import { resolve } from '$app/paths'
  import PageContainer from '$lib/components/PageContainer.svelte'
  import PageHeading from '$lib/components/PageHeading.svelte'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()
</script>

<svelte:head><title>Sandbox sign-in</title></svelte:head>

<PageContainer>
  <div class="page-content-narrow py-6">
    <PageHeading title="Sandbox sign-in" subtitle="Pick who to sign in as." />
    {#if data.discordLogin}
      <p class="mb-4">
        <!-- eslint-disable svelte/no-navigation-without-resolve -- resolved, but the rule rejects query strings -->
        <a
          class="underline"
          href={`${resolve('/auth/login')}?discord&returnTo=${encodeURIComponent(data.returnTo)}`}
          data-sveltekit-reload>Use Discord instead</a
        >
        <!-- eslint-enable svelte/no-navigation-without-resolve -->
      </p>
    {/if}
    <!-- A full page load, so the header picks up the new session. -->
    <form method="POST" class="grid gap-2 sm:grid-cols-2">
      <input type="hidden" name="returnTo" value={data.returnTo} />
      {#each data.profiles as profile (profile.id)}
        <button
          name="id"
          value={profile.id}
          class="flex justify-between gap-4 rounded border border-white/15 px-3 py-2 text-left hover:bg-white/10"
        >
          <span>{profile.name}</span>
          <span class="opacity-70">{profile.about}</span>
        </button>
      {/each}
    </form>
  </div>
</PageContainer>
