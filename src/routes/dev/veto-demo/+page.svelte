<script lang="ts">
  import VetoPanel from '$lib/components/VetoPanel.svelte'
  import { teamAbbreviation } from '$lib/components/vetoPresentation'
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { page } from '$app/state'

  let { data } = $props()

  const demoTeams = [
    { id: 'demo-a', name: 'Demo Dragons', logo: null, tag: 'DRG' },
    { id: 'demo-b', name: 'Sample Sharks', logo: null, tag: null },
  ]
  // Layout checks: ?a=&b= override team names, ?nologo=a|b drops that crest.
  // ?teams=random loads two random approved teams (the Shuffle button below).
  const params = $derived(page.url.searchParams)
  const teams = $derived(
    demoTeams.map((team, index) => {
      const slot = index ? 'b' : 'a'
      const name = params.get(slot)
      return {
        ...team,
        ...data.leagueTeams[index],
        ...(name ? { name, tag: null } : {}),
        ...(params.get('nologo') === slot ? { logo: null } : {}),
      }
    })
  )
  const captainLabels = $derived(
    teams.map((team) => `${teamAbbreviation(team.name, team.tag)} captain`)
  )
  const views = $derived([
    { id: 'admin', label: 'Admin', name: 'Admin', teamId: null, isAdmin: true },
    ...teams.map((team, index) => {
      const slot = index === 0 ? 'A' : 'B'
      const label =
        captainLabels[0] === captainLabels[1] ? `Team ${slot} captain` : captainLabels[index]
      return {
        id: team.id,
        label,
        name: `${label}, ${team.name}`,
        teamId: team.id,
        isAdmin: false,
      }
    }),
    { id: 'spectator', label: 'Spectator', name: 'Spectator', teamId: null, isAdmin: false },
  ])
  let viewId = $state('admin')
  const view = $derived(views.find((role) => role.id === viewId) ?? views[0])

  function shuffleTeams() {
    void goto(`${resolve('/dev/veto-demo')}?teams=random&r=${Date.now()}`, {
      replaceState: true,
      noScroll: true,
    })
  }
</script>

<svelte:head><title>Map veto demo</title></svelte:head>

<div class="demo">
  <div class="demo-bar">
    <div class="demo-title">
      <h1>Map veto demo</h1>
      <button type="button" class="demo-shuffle" onclick={shuffleTeams}>Shuffle teams</button>
    </div>
    <div class="demo-views" role="group" aria-label="View as">
      <span class="demo-label" aria-hidden="true">View as</span>
      {#each views as role (role.id)}
        <button
          type="button"
          aria-label={role.name}
          aria-pressed={viewId === role.id}
          onclick={() => (viewId = role.id)}>{role.label}</button
        >
      {/each}
    </div>
  </div>
  <!-- Same sheet the match page puts the panel in -->
  <div class="sheet">
    <VetoPanel
      variant="demo"
      transport={{
        url: '/api/matches/demo/veto',
        headers: { 'x-demo-viewer': view.isAdmin ? 'admin' : (view.teamId ?? 'spectator') },
      }}
      {teams}
      initial={data.initial}
      teamId={view.teamId}
      isAdmin={view.isAdmin}
      showLockedLineup
      plans={data.plans}
      art={data.art}
      scenes={data.scenes}
    />
  </div>
</div>

<style>
  .demo {
    --board: #201e30;
    --mist: #c9c3d8;
    --display: 'Nippo', sans-serif;
    --body: system-ui, sans-serif;
    font-family: var(--body);
    max-width: 80rem;
    margin: clamp(0.75rem, 3vw, 2rem) auto;
    padding: 0 1rem;
  }
  .sheet > :global(.vp) {
    border-top: 0;
  }
  .demo-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.375rem 1.5rem;
    margin-bottom: 0.75rem;
    font-size: 0.875rem;
    color: var(--text);
  }
  .demo-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
  }
  .demo-shuffle {
    min-height: 2.75rem;
    padding: 0 0.875rem;
    border: 1px solid var(--tertiary-background);
    border-radius: 0.5rem;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .demo-shuffle:hover {
    background: var(--tertiary-background);
  }
  .demo-shuffle:focus-visible,
  .demo-views button:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
  .demo-views {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem;
    max-width: 100%;
    padding: 0.25rem;
    border: 1px solid var(--tertiary-background);
    border-radius: 0.75rem;
  }
  .demo-label {
    padding-inline: 0.625rem 0.375rem;
    white-space: nowrap;
  }
  .demo-views button {
    min-height: 2.75rem;
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
    padding: 0 0.875rem;
    border: 0;
    border-radius: 0.5rem;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }
  .demo-views button:hover {
    background: var(--tertiary-background);
  }
  .demo-views button[aria-pressed='true'] {
    background: var(--accent);
    box-shadow: inset 0 0 0 1px var(--accent-text);
    text-decoration: underline;
    text-underline-offset: 0.2em;
  }
  @media (max-width: 32rem) {
    .demo {
      margin-block: 0.5rem;
    }
    .demo-bar {
      margin-bottom: 0.5rem;
    }
    .demo-views {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      width: 100%;
    }
    .demo-label {
      display: none;
    }
    .demo-views button {
      padding-inline: 0.125rem;
      font-size: 0.8125rem;
      line-height: 1.2;
    }
  }
  .demo .sheet {
    background: var(--board);
    border: 1px solid #524965;
    border-radius: 1rem;
    overflow: clip;
  }
  .demo-bar h1 {
    margin: 0;
    font: 600 1rem/1.25 var(--display);
    color: var(--mist);
  }
  .demo :global(.sheet-body) {
    padding: clamp(0.875rem, 2.5vw, 2rem);
  }
  .demo :global(.vp-order) {
    margin-block: 1.4rem 1rem;
  }
  .demo :global(.vp-order h3) {
    font: 600 1.2rem/1.25 var(--display);
    color: white;
  }
  /* 4 columns clip "Spectator" at 320px */
  @media (max-width: 22rem) {
    .demo-views {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
