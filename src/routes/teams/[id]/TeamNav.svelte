<!-- Above the team sheet: back to the event's teams, and a searchable list to jump to another one. -->
<script lang="ts">
  import { ArrowLeft } from '@lucide/svelte'
  import { goto } from '$app/navigation'
  import { resolve } from '$app/paths'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import type { SeasonTeam } from '#lib/server/teams/season-teams.ts'

  let {
    teamId,
    season,
    teams,
  }: {
    teamId: string
    season: { code: string; name: string }
    teams: SeasonTeam[]
  } = $props()

  const options = $derived(
    teams.map((t) => ({
      value: t.id,
      label: t.tag ? `${t.name} [${t.tag}]` : t.name,
      group: t.disbanded ? 'Disbanded' : undefined,
    }))
  )

  function open(id: string) {
    if (id !== teamId) goto(resolve('/teams/[id]', { id }))
  }
</script>

<nav class="team-nav" aria-label="Event teams">
  <a
    href={`${resolve('/events/[seasonCode]', { seasonCode: season.code })}?tab=teams`}
    class="back"
  >
    <ArrowLeft size={14} />
    <span>{season.name} teams</span>
  </a>
  {#if teams.length > 1}
    <div class="switcher" role="group" aria-label="Switch team">
      <CustomSelect {options} value={teamId} searchable onSelect={open} />
    </div>
  {/if}
</nav>

<style>
  .team-nav {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    margin-bottom: 0.75rem;
    /* The global nav style adds a shadow; this sits flat on the page. */
    box-shadow: none;
  }

  .back {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    min-height: 2.25rem;
    font-size: 0.8125rem;
    font-weight: 600;
    color: rgba(255, 255, 255, 0.72);
  }

  .back:hover {
    color: #fff;
  }

  .switcher {
    width: 16rem;
    max-width: 100%;
  }

  @media (max-width: 640px) {
    .back {
      min-height: 2.75rem;
    }

    .switcher {
      width: 100%;
    }

    .switcher :global(.select-trigger) {
      min-height: 2.75rem;
    }

    /* 16px keeps iOS from zooming in when the search box takes focus. */
    .switcher :global(.search-input) {
      font-size: 1rem;
    }
  }
</style>
