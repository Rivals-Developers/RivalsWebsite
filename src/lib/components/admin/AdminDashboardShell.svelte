<script lang="ts">
  import { ArrowRight, Calculator, FileText, RefreshCw, Upload } from '@lucide/svelte'
  import { resolve } from '$app/paths'

  import type { AdminTabId } from '#lib/admin/types.ts'
  import type { Snippet } from 'svelte'

  interface Props {
    activeTab: AdminTabId
    counts: {
      users: number
      teams: number
      matches: number
      seasons: number
      pickems: number
      accolades: number
      hallOfFame: number
      moderation: number
      signups: number
    }
    isLoading: boolean
    errorMessage: string | null
    successMessage: string | null
    /** What is being saved right now, if anything. */
    busyMessage?: string | null
    onTabChange: (tab: AdminTabId) => void
    onRefresh: () => void
    children: Snippet
  }

  let {
    activeTab,
    counts,
    isLoading,
    errorMessage,
    successMessage,
    busyMessage = null,
    onTabChange,
    onRefresh,
    children,
  }: Props = $props()

  /*
   * The tab strip used to be nine hand-written buttons that drifted apart
   * whenever one was edited. Driving it from data keeps every tab identical
   * and makes the count badges consistent.
   */
  type Tab = {
    id: AdminTabId
    label: string
    count: number
    /** Counts that mean "needs attention" are hidden when they are zero. */
    hideZero?: boolean
  }

  const tabs = $derived<Tab[]>([
    { id: 'users', label: 'Users', count: counts.users },
    { id: 'teams', label: 'Teams', count: counts.teams },
    { id: 'matches', label: 'Matches', count: counts.matches },
    { id: 'seasons', label: 'Seasons', count: counts.seasons },
    { id: 'pickems', label: "Pick'em", count: counts.pickems },
    { id: 'accolades', label: 'Accolades', count: counts.accolades },
    { id: 'hall-of-fame', label: 'HOF', count: counts.hallOfFame },
    { id: 'moderation', label: 'Moderation', count: counts.moderation, hideZero: true },
    { id: 'signups', label: 'Signups', count: counts.signups, hideZero: true },
  ])

  /** Queues waiting on an admin, each opening its own tab. */
  const waiting = $derived(
    tabs
      .filter((tab) => tab.hideZero && tab.count > 0)
      .map((tab) => ({
        ...tab,
        label: tab.id === 'signups' ? 'to review in Signups' : 'to review in Moderation',
      }))
  )

  const imports = [
    { href: '/admin/standings', label: 'Standings', variant: 'admin-btn-warn' },
    { href: '/admin/matches-import', label: 'Matches', variant: 'admin-btn-accent' },
    { href: '/admin/stats-import', label: 'Stats', variant: 'admin-btn-info' },
  ] as const

  const dataTools = [
    { href: '/admin/riot-identities', label: 'Identities' },
    { href: '/admin/stat-aliases', label: 'Stat Aliases' },
    { href: '/admin/discord-roles', label: 'Discord Roles' },
  ] as const
</script>

<div class="admin-page">
  <div class="page-content">
    <header class="admin-masthead">
      <h1 class="admin-title">Admin Dashboard</h1>

      <div class="admin-masthead-actions">
        <!-- Import links sit under an overhead caption in their own framed tray, separated from non-import tools. -->
        <div class="admin-action-col">
          <span class="admin-group-caption" aria-hidden="true">
            <Upload size={11} /> Import
          </span>
          <div class="admin-import-group" role="group" aria-label="Import">
            {#each imports as item (item.href)}
              <a href={resolve(item.href)} class="admin-btn admin-btn-sm {item.variant}">
                {item.label}
              </a>
            {/each}
          </div>
        </div>

        <span class="admin-actions-divider" aria-hidden="true"></span>

        <div class="admin-action-col">
          <span class="admin-group-caption admin-group-caption-muted" aria-hidden="true">
            Manage
          </span>
          <div class="admin-tools-group" role="group" aria-label="Tools">
            {#each dataTools as item (item.href)}
              <a href={resolve(item.href)} class="admin-btn admin-btn-sm admin-btn-muted">
                {item.label}
              </a>
            {/each}
            <a
              href={resolve('/admin/content')}
              class="admin-btn admin-btn-sm admin-btn-muted admin-refresh"
              title="Edit the rulebook and FAQ"
              aria-label="Rulebook & FAQ"
            >
              <FileText size={15} />
              <span class="admin-refresh-text">Rulebook & FAQ</span>
            </a>
            <!-- Admins can reach this page even while it is hidden from the header. -->
            <a
              href={resolve('/team-balance')}
              class="admin-btn admin-btn-sm admin-btn-muted admin-refresh"
              title="Open the team calculator"
              aria-label="Team calculator"
            >
              <Calculator size={15} />
              <span class="admin-refresh-text">Calculator</span>
            </a>
          </div>
        </div>

        <span class="admin-actions-divider" aria-hidden="true"></span>

        <div class="admin-action-col admin-action-col-refresh">
          <span class="admin-group-caption admin-group-caption-spacer" aria-hidden="true">
            &nbsp;
          </span>
          <div class="admin-tools-group">
            <button
              type="button"
              class="admin-btn admin-btn-sm admin-btn-muted admin-refresh"
              onclick={onRefresh}
              disabled={isLoading}
              title="Refresh data"
              aria-label="Refresh data"
            >
              <RefreshCw size={15} class={isLoading ? 'animate-spin' : ''} />
              <span class="admin-refresh-text">Refresh</span>
            </button>
          </div>
        </div>
      </div>
    </header>

    {#if waiting.length > 0}
      <section class="admin-waiting" aria-label="Waiting for you">
        {#each waiting as queue (queue.id)}
          <button type="button" class="admin-waiting-item" onclick={() => onTabChange(queue.id)}>
            <span><strong>{queue.count}</strong> {queue.label}</span>
            <ArrowRight size={16} aria-hidden="true" />
          </button>
        {/each}
      </section>
    {/if}

    <div class="admin-panel">
      <!-- Tabs stay on one line and scroll horizontally rather than wrapping. -->
      <div class="admin-tabs" role="tablist">
        {#each tabs as tab (tab.id)}
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            class={['admin-tab', { 'admin-tab-active': activeTab === tab.id }]}
            onclick={() => onTabChange(tab.id)}
          >
            <span>{tab.label}</span>
            {#if !tab.hideZero || tab.count > 0}
              <span class="admin-tab-count">{tab.count}</span>
            {/if}
          </button>
        {/each}
      </div>

      <!-- Sticks under the header: most save buttons sit far below the tabs. -->
      <div class="admin-banners" aria-live="polite">
        {#if busyMessage}
          <div class="admin-banner admin-banner-busy">{busyMessage}</div>
        {/if}
        {#if errorMessage}
          <div class="admin-banner admin-banner-error">{errorMessage}</div>
        {/if}
        {#if successMessage}
          <div class="admin-banner admin-banner-success">{successMessage}</div>
        {/if}
      </div>

      <div class="admin-panel-body">
        {@render children()}
      </div>
    </div>
  </div>
</div>

<style src="./AdminDashboardShell.css"></style>
