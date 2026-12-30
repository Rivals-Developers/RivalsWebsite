<script lang="ts">
  import AdminDashboardShell from './AdminDashboardShell.svelte'
  import type { AdminTabId } from '#lib/admin/types.ts'

  interface Props {
    moderation?: number
    signups?: number
    tall?: boolean
    onTabChange?: (tab: AdminTabId) => void
  }

  let { moderation = 0, signups = 0, tall = false, onTabChange = () => {} }: Props = $props()
</script>

<AdminDashboardShell
  activeTab="users"
  counts={{
    users: 3,
    teams: 2,
    matches: 4,
    seasons: 1,
    pickems: 0,
    accolades: 0,
    hallOfFame: 0,
    moderation,
    signups,
  }}
  isLoading={false}
  errorMessage="Something went wrong"
  successMessage="Saved successfully"
  {onTabChange}
  onRefresh={() => {}}
>
  Admin body content
  {#if tall}<div style="height: 4000px"></div>{/if}
</AdminDashboardShell>
