<script lang="ts">
  import { ArrowRight } from '@lucide/svelte'
  import { refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
  import type { TeamHistory } from '#lib/server/teams/history.ts'

  let {
    teamId,
    history,
    isAdmin,
    continuesOptions,
  }: {
    teamId: string
    history: TeamHistory & { continuesTeamId: string | null }
    isAdmin: boolean
    continuesOptions: Array<{ value: string; label: string }>
  } = $props()

  const FIELD_LABEL = { name: 'Name', tag: 'Tag', logo: 'Logo' } as const

  let busy = $state(false)
  let failure = $state<string | null>(null)

  const formatDay = (value: string) =>
    new Date(value).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: LEAGUE_TIME_ZONE,
    })

  async function save(method: 'PATCH' | 'PUT', body: Record<string, unknown>) {
    busy = true
    failure = null
    try {
      const res = await fetch(`/api/admin/teams/${teamId}/history`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const result = await res.json().catch(() => null)
        failure = result?.message ?? 'Failed to update team history'
        return
      }
      await refreshAll()
    } catch {
      failure = 'Failed to update team history'
    } finally {
      busy = false
    }
  }
</script>

<section class="history" aria-labelledby="history-title">
  <div class="sheet-head">
    <h2 class="sheet-title" id="history-title">Team history</h2>
  </div>
  <div class="sheet-body blocks">
    {#if history.changes.length > 0}
      <div>
        <h3 class="group">Changes</h3>
        <ul class="list">
          {#each history.changes as change (change.id)}
            <li class={['change', change.hidden && 'hidden-change']}>
              <span class="label">{FIELD_LABEL[change.field]}</span>
              <span class="values">
                {#each [change.from, change.to] as value, i (i)}
                  {#if i === 1}<ArrowRight
                      size={12}
                      aria-label="changed to"
                      class="history-arrow"
                    />{/if}
                  {#if value && change.field === 'logo'}
                    <img src={value} alt={i === 0 ? 'Old logo' : 'New logo'} class="logo" />
                  {:else}
                    <span class={['value', i === 0 && 'old']}>{value ?? 'None'}</span>
                  {/if}
                {/each}
              </span>
              <span class="when">
                {change.hidden ? 'Hidden · ' : ''}{change.season
                  ? `${change.season} · `
                  : ''}{formatDay(change.changed_at)}
              </span>
              {#if isAdmin}
                <button
                  type="button"
                  class="action"
                  disabled={busy}
                  title={change.hidden
                    ? 'Show this change to everyone again'
                    : 'Hide from the public history (typo fix or wrong upload)'}
                  onclick={() => save('PATCH', { changeId: change.id, hidden: !change.hidden })}
                >
                  {change.hidden ? 'Restore' : 'Hide'}
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if history.seasons.length > 0}
      <div>
        <h3 class="group">Seasons</h3>
        <ul class="list">
          {#each history.seasons as season (season.id)}
            <li class="season">
              {#if season.logo_url}
                <img src={season.logo_url} alt="" class="logo" />
              {:else}
                <span class="logo"></span>
              {/if}
              {#if season.id === teamId}
                <span class="value" aria-current="page">{season.name}</span>
              {:else}
                <a href={resolve(`teams/${season.id}`)} class="value">{season.name}</a>
              {/if}
              {#if season.tag}<span class="tag">[{season.tag}]</span>{/if}
              <span class="when">{season.season ?? ''}</span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if isAdmin}
      <div class="link">
        <span class="link-label">Same team as (earlier season)</span>
        <CustomSelect
          options={[{ value: '', label: 'None, this is a new team' }, ...continuesOptions]}
          value={history.continuesTeamId ?? ''}
          compact={true}
          disabled={busy}
          onSelect={(value) => save('PUT', { continuesTeamId: value || null })}
        />
      </div>
    {/if}
    {#if failure}<p class="failure" role="alert">{failure}</p>{/if}
  </div>
</section>

<style>
  .history {
    border-top: 1px solid rgba(255, 255, 255, 0.08);
  }

  /* Side by side when the section spans the page, stacked in a column. */
  .blocks {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
    gap: 0.25rem 3rem;
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  .change,
  .season {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    min-height: 1.75rem;
    font-size: 0.8125rem;
  }

  .label {
    width: 2.5rem;
    flex-shrink: 0;
    color: rgba(255, 255, 255, 0.55);
  }

  .values {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
    min-width: 0;
  }

  .values :global(.history-arrow) {
    flex-shrink: 0;
    color: rgba(255, 255, 255, 0.45);
  }

  .value {
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--text);
    text-decoration: none;
  }

  .value.old {
    color: rgba(255, 255, 255, 0.6);
  }

  a.value:hover {
    color: var(--accent-text);
  }

  .logo {
    width: 1.75rem;
    height: 1.75rem;
    flex-shrink: 0;
    object-fit: contain;
  }

  .tag {
    color: rgba(255, 255, 255, 0.55);
  }

  .when {
    margin-left: auto;
    font-size: 0.75rem;
    color: rgba(255, 255, 255, 0.55);
    font-variant-numeric: tabular-nums;
  }

  .hidden-change .values {
    opacity: 0.5;
    text-decoration: line-through;
  }

  .group {
    margin: 0.75rem 0 0.375rem;
    font-size: 0.625rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: rgba(255, 255, 255, 0.5);
  }

  .action {
    padding: 0.0625rem 0.375rem;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 0.25rem;
    background: transparent;
    font-size: 0.6875rem;
    color: rgba(255, 255, 255, 0.55);
    cursor: pointer;
  }

  .action:hover:not(:disabled) {
    color: var(--text);
    border-color: rgba(255, 255, 255, 0.3);
  }

  .action:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .link {
    max-width: 28rem;
    margin-top: 0.75rem;
  }

  .link-label {
    display: block;
    margin-bottom: 0.25rem;
    font-size: 0.75rem;
    color: rgba(255, 255, 255, 0.55);
  }

  .failure {
    margin: 0.375rem 0 0;
    font-size: 0.75rem;
    color: var(--bad-text);
  }
</style>
