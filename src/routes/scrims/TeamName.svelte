<!-- A side's name, linked to its team page when it has one. Pickup players have none. -->
<script lang="ts">
  import { resolve } from '$app/paths'
  import type { Team } from '#lib/scrims/rules.ts'
  let { team }: { team: Team } = $props()
</script>

{#if team.has_page}<a href={resolve('/teams/[id]', { id: team.id })}>{team.name}</a
  >{:else}{team.name}{/if}

<style>
  a {
    color: inherit;
    text-decoration: none;
  }
  a:focus-visible {
    text-decoration: underline;
  }
  @media (hover: hover) {
    a:hover {
      text-decoration: underline;
    }
  }
</style>
