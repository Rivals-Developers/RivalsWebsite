<script lang="ts">
  import { refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { ArrowLeft } from '@lucide/svelte'
  import { adminJsonRequest } from '#lib/admin/api.ts'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import AdminActionConfirmationModal from '#lib/components/admin/AdminActionConfirmationModal.svelte'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()
  const overview = $derived(data.overview)

  const members = $derived(overview.teams.flatMap((t) => t.members))
  const pending = $derived(members.filter((m) => m.state === 'pending').length)
  const synced = $derived(members.filter((m) => m.state === 'has').length)
  const attention = $derived(
    members.filter((m) => m.state === 'failed' || m.state === 'unlinked' || m.state === 'blocked')
      .length
  )
  const held = $derived(overview.removals.filter((r) => r.held))

  const STATE = {
    has: { label: 'Has role', pill: 'pill-good' },
    pending: { label: 'Will get role', pill: 'pill-info' },
    failed: { label: 'Failed', pill: 'pill-warn' },
    blocked: { label: 'Waiting on role', pill: 'pill-muted' },
    unlinked: { label: 'No linked Discord', pill: 'pill-warn' },
  } as const

  const players = (n: number) => `${n} player${n === 1 ? '' : 's'}`

  type Action = 'enable' | 'disable' | 'approve-removals'
  let confirming = $state<Action | null>(null)
  let busy = $state(false)
  let errorMessage = $state<string | null>(null)

  const confirmText = $derived(
    confirming === 'enable'
      ? {
          title: 'Turn on role sync',
          message: `${players(pending)} will get their team's role over the next few minutes. Roles then follow every roster change.`,
          label: 'Turn on',
        }
      : confirming === 'disable'
        ? {
            title: 'Turn off role sync',
            message: 'Everyone keeps the roles they have now. Roster changes stop updating them.',
            label: 'Turn off',
          }
        : {
            title: 'Remove team roles',
            message: `Take ${held.length} team roles away from the players listed?`,
            label: 'Remove roles',
          }
  )

  async function run() {
    const action = confirming
    if (!action) return
    busy = true
    errorMessage = null
    try {
      await adminJsonRequest('/api/admin/discord-roles', {
        method: 'POST',
        body: {
          action,
          ...(action === 'approve-removals' && {
            removals: held.map(({ discordId, roleId }) => ({ discordId, roleId })),
          }),
        },
        fallbackMessage: 'Failed to save',
      })
      await refreshAll()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to save'
    } finally {
      busy = false
      confirming = null
    }
  }
</script>

<PageContainer>
  <div class="flex justify-center py-6 sm:py-8">
    <div class="w-full max-w-5xl min-w-0 space-y-5">
      <header class="admin-import-head">
        <div class="min-w-0">
          <h1 class="admin-import-title">Discord Roles</h1>
          <p class="admin-hint mt-1">
            Gives each rostered player their team's Discord role and takes it away when they leave.
            It only takes away roles it gave, so roles you gave to anyone else stay.
          </p>
        </div>
        <a href={resolve('/admin')} class="admin-back-link">
          <ArrowLeft size={14} /> Admin
        </a>
      </header>

      {#if errorMessage}
        <div class="admin-alert admin-alert-error" role="alert">{errorMessage}</div>
      {/if}
      {#if !overview.configured}
        <div class="admin-alert admin-alert-warn">
          The Discord bot isn't set up here, so nothing changes in Discord.
        </div>
      {:else if overview.problem}
        <div class="admin-alert admin-alert-error">{overview.problem}</div>
      {/if}

      <section class="admin-card admin-card-pad sync-row">
        <div class="min-w-0 flex-1">
          <div class="admin-section-title">Role sync is {overview.enabled ? 'on' : 'off'}</div>
          <p class="admin-hint mt-1">
            {overview.enabled
              ? 'Roster changes reach Discord within a few minutes.'
              : 'Check the teams below, then turn it on.'}
          </p>
        </div>
        <button
          type="button"
          class="admin-btn {overview.enabled ? 'admin-btn-neutral' : 'admin-btn-go'}"
          disabled={busy}
          onclick={() => (confirming = overview.enabled ? 'disable' : 'enable')}
        >
          {overview.enabled ? 'Turn off' : 'Turn on'}
        </button>
      </section>

      <section class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="admin-stat">
          <div class="admin-stat-label">Given by the bot</div>
          <div class="admin-stat-value">{synced}</div>
        </div>
        <div class="admin-stat">
          <div class="admin-stat-label">{overview.enabled ? 'On the way' : 'Will get a role'}</div>
          <div class="admin-stat-value">{pending}</div>
        </div>
        <div class="admin-stat">
          <div class="admin-stat-label">Need attention</div>
          <div class="admin-stat-value">{attention}</div>
        </div>
      </section>

      {#if overview.removals.length > 0}
        <section class="admin-card admin-card-pad">
          <div class="sync-row">
            <div class="min-w-0 flex-1">
              <div class="admin-section-title">Roles to remove</div>
              <p class="admin-hint mt-1">
                {held.length > 0
                  ? 'This many at once needs your approval. Check that the rosters are right first.'
                  : 'These players left their team or changed Discord account.'}
              </p>
            </div>
            {#if held.length > 0}
              <button
                type="button"
                class="admin-btn admin-btn-warn"
                disabled={busy}
                onclick={() => (confirming = 'approve-removals')}
              >
                Approve {held.length} removals
              </button>
            {/if}
          </div>
          <ul class="mt-3 space-y-1 text-sm">
            {#each overview.removals as r (`${r.discordId}:${r.roleId}`)}
              <li>
                {r.player} · {r.role}
                {#if r.error}<span class="member-error">{r.error}</span>{/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if overview.teams.length === 0}
        <div class="admin-note">There are no approved teams in the active or upcoming season.</div>
      {/if}
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {#each overview.teams as team (team.id)}
          <section class="admin-card admin-card-pad min-w-0">
            <h2 class="admin-section-title">{team.name}</h2>
            {#if team.problem}
              <p class="team-problem">{team.problem}</p>
            {:else if team.roleName}
              <p class="admin-hint mt-1">@{team.roleName}</p>
            {/if}
            <ul class="mt-3 space-y-2 text-sm">
              {#each team.members as member, i (i)}
                <li>
                  <div class="member">
                    <span class="min-w-0 truncate">{member.name}</span>
                    <span class="pill {STATE[member.state].pill}">{STATE[member.state].label}</span>
                  </div>
                  {#if member.error}<span class="member-error">{member.error}</span>{/if}
                </li>
              {:else}
                <li class="admin-hint">Nobody on the roster.</li>
              {/each}
            </ul>
          </section>
        {/each}
      </div>
    </div>
  </div>

  <AdminActionConfirmationModal
    open={confirming !== null}
    title={confirmText.title}
    message={confirmText.message}
    warning={null}
    tone={confirming === 'approve-removals' ? 'danger' : 'default'}
    confirmLabel={confirmText.label}
    onCancel={() => (confirming = null)}
    onConfirm={run}
  />
</PageContainer>

<style>
  .sync-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-md);
  }
  .member {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-md);
  }
  .member-error {
    display: block;
    font-size: var(--fs-micro);
    color: var(--gold-text);
  }
  .team-problem {
    margin-top: 0.25rem;
    font-size: 0.8rem;
    color: var(--gold-text);
  }
  .pill {
    flex-shrink: 0;
    border-radius: var(--r-sm);
    padding: 0.1rem 0.5rem;
    font-size: var(--fs-micro);
    font-weight: 600;
  }
  .pill-good {
    background: rgba(74, 222, 128, 0.12);
    color: var(--good-text);
  }
  .pill-info {
    background: rgba(96, 165, 250, 0.14);
    color: #93c5fd;
  }
  .pill-warn {
    background: rgba(251, 191, 36, 0.12);
    color: var(--gold-text);
  }
  .pill-muted {
    background: rgba(255, 255, 255, 0.08);
    color: rgba(255, 255, 255, 0.65);
  }
</style>
