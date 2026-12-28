<script lang="ts">
  import PageContainer from '#lib/components/PageContainer.svelte'
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import AdminActionConfirmationModal from '#lib/components/admin/AdminActionConfirmationModal.svelte'
  import { adminJsonRequest } from '#lib/admin/api.ts'
  import { refreshAll } from '$app/navigation'
  import { resolve } from '$app/paths'
  import { ArrowLeft, Check, Link2, Loader2, RotateCcw, X } from '@lucide/svelte'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()
  const review = $derived(data.review)

  type Suggestion = (typeof review.suggestions)[number]
  type StatName = (typeof review.unlinked)[number]
  type ActionResult = {
    rowsChanged: number
    score: { before: number | null; after: number | null } | null
    othersRescored: number
  } | null

  let busyKey = $state<string | null>(null)
  let errorMessage = $state<string | null>(null)
  let successMessage = $state<string | null>(null)

  const noBonusCount = $derived(review.players.filter((p) => !p.hasBonus).length)
  const playerOptions = $derived(
    review.players.map((p) => ({
      value: p.profileId,
      label: p.label,
      group: p.hasBonus ? 'Has a bonus' : 'No bonus yet',
    }))
  )

  // Manual linking: pick a player, then find their old name among the unlinked ones.
  let manualPlayer = $state('')
  let manualSearch = $state('')
  const manualPlayerInfo = $derived(review.players.find((p) => p.profileId === manualPlayer))
  const manualMatches = $derived.by(() => {
    const q = manualSearch.trim().toLowerCase()
    if (!q) return [] as StatName[]
    return review.unlinked
      .filter((n) => n.names.some((name) => name.toLowerCase().includes(q)))
      .slice(0, 15)
  })

  function seasonSummary(name: StatName): string {
    return name.seasons
      .map((s) => `${s.name}: ${s.rounds} rds${s.rank ? ` · ${s.rank}` : ''}`)
      .join('  |  ')
  }

  function formatDate(value: string): string {
    const d = new Date(value)
    return Number.isFinite(d.getTime()) ? d.toLocaleString() : '—'
  }

  function describeResult(result: ActionResult, verb: string): string {
    if (!result) return verb
    const parts = [`${verb} ${result.rowsChanged} stat row${result.rowsChanged === 1 ? '' : 's'}`]
    if (result.score)
      parts.push(`signup score ${result.score.before ?? '—'} → ${result.score.after ?? '—'}`)
    if (result.othersRescored > 0) {
      parts.push(
        `${result.othersRescored} other score${result.othersRescored === 1 ? '' : 's'} adjusted slightly`
      )
    }
    return parts.join('; ') + '.'
  }

  type ConfirmRequest = {
    title: string
    message: string
    confirmLabel: string
    warning?: string | null
    tone?: 'default' | 'danger'
  }
  let confirmRequest = $state<ConfirmRequest | null>(null)
  let resolveConfirm: ((confirmed: boolean) => void) | null = null

  function askConfirm(request: ConfirmRequest): Promise<boolean> {
    resolveConfirm?.(false)
    confirmRequest = request
    return new Promise((done) => (resolveConfirm = done))
  }

  function settleConfirm(confirmed: boolean) {
    resolveConfirm?.(confirmed)
    resolveConfirm = null
    confirmRequest = null
  }

  async function send(
    key: string,
    body: Record<string, unknown>,
    done: (r: ActionResult) => string
  ) {
    busyKey = key
    errorMessage = null
    successMessage = null
    try {
      const { result } = await adminJsonRequest<{ result: ActionResult }>(
        '/api/admin/stat-aliases',
        {
          method: 'POST',
          body,
          fallbackMessage: 'Failed to save the decision',
        }
      )
      successMessage = done(result)
      await refreshAll()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to save the decision'
    } finally {
      busyKey = null
    }
  }

  async function link(name: StatName, profileId: string, player: string, warnings: string[] = []) {
    const confirmed = await askConfirm({
      title: 'Link past stats',
      message: `Credit every stat line recorded as "${name.names.join('", "')}" to ${player}?\n\n${seasonSummary(name)}\n\nTheir signup score is recalculated straight away. This can be undone below.`,
      warning: warnings.length ? warnings.join('. ') + '.' : null,
      confirmLabel: 'Link',
    })
    if (!confirmed) return
    await send(
      `link:${name.base}:${profileId}`,
      { action: 'link', base: name.base, profileId },
      (r) => describeResult(r, `${player} ← "${name.names[0]}": linked`)
    )
  }

  async function reject(s: Suggestion) {
    await send(
      `reject:${s.base}:${s.profileId}`,
      { action: 'reject', base: s.base, profileId: s.profileId },
      () => `"${s.names[0]}" will not be suggested for ${s.player} again.`
    )
  }

  async function undo(decision: (typeof review.decisions)[number]) {
    const confirmed = await askConfirm({
      title: decision.kind === 'linked' ? 'Undo link' : 'Undo rejection',
      message:
        decision.kind === 'linked'
          ? `Unlink "${decision.names.join('", "')}" from ${decision.player}? The ${decision.rowsLinked} rows go back to unlinked and their score is recalculated.`
          : `Allow "${decision.names[0] ?? decision.base}" to be suggested for ${decision.player} again?`,
      confirmLabel: 'Undo',
      tone: decision.kind === 'linked' ? 'danger' : 'default',
    })
    if (!confirmed) return
    await send(`undo:${decision.id}`, { action: 'undo', actionId: decision.id }, (r) =>
      decision.kind === 'linked' ? describeResult(r, 'Unlinked') : 'Rejection undone.'
    )
  }
</script>

<PageContainer>
  <div class="flex justify-center py-6 sm:py-8">
    <div class="w-full max-w-5xl min-w-0 space-y-5">
      <header class="admin-import-head">
        <div class="min-w-0">
          <h1 class="admin-import-title">Stat Aliases</h1>
          <p class="admin-hint mt-1">
            Seasons 1-4 stats were imported by in-game name only. A player who has since renamed
            gets no league-performance bonus until their old name is linked to them. Each time this
            page loads, it checks every {review.season?.name ?? 'signup season'} player's Riot names,
            Discord names, signup handles and past rosters against the unlinked names.
          </p>
        </div>
        <a href={resolve('/admin')} class="admin-back-link">
          <ArrowLeft size={14} /> Admin
        </a>
      </header>

      {#if errorMessage}
        <div class="admin-alert admin-alert-error">{errorMessage}</div>
      {/if}
      {#if successMessage}
        <div class="admin-note">{successMessage}</div>
      {/if}

      {#if !review.season}
        <div class="admin-note">No season is taking signups, so there is no one to check.</div>
      {:else}
        <section class="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div class="admin-stat">
            <div class="admin-stat-label">Suggestions</div>
            <div class="admin-stat-value">{review.suggestions.length}</div>
          </div>
          <div class="admin-stat">
            <div class="admin-stat-label">Signups without a bonus</div>
            <div class="admin-stat-value">{noBonusCount} / {review.players.length}</div>
          </div>
          <div class="admin-stat">
            <div class="admin-stat-label">Unlinked past names</div>
            <div class="admin-stat-value">{review.unlinked.length}</div>
          </div>
        </section>

        <section class="admin-card admin-card-pad">
          <div class="admin-section-title">Suggested links</div>
          <div class="admin-hint mt-1 mb-3">
            <strong>Strong</strong> means one of the player's own names matches exactly.
            <strong>Possible</strong> means the name is only similar, or the player was on the team that
            name played for. Check those before approving.
          </div>

          {#if review.suggestions.length === 0}
            <div class="admin-note">
              Nothing to review. If you know a player's old name, link it by hand below.
            </div>
          {:else}
            <div class="space-y-2">
              {#each review.suggestions as s (`${s.base}:${s.profileId}`)}
                {const key = $derived(`${s.base}:${s.profileId}`)}
                <div class="alias-row">
                  <div class="min-w-0 flex-1 space-y-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                      <span class="font-semibold" style="color: var(--text);">{s.player}</span>
                      <span style="color: rgba(255, 255, 255, 0.45);">←</span>
                      <span class="font-semibold" style="color: var(--text);">
                        "{s.names.join('", "')}"
                      </span>
                      <span class="pill {s.confidence === 'strong' ? 'pill-good' : 'pill-warn'}">
                        {s.confidence}
                      </span>
                      {#if !s.hasBonus}
                        <span class="pill pill-muted">no bonus yet</span>
                      {/if}
                    </div>
                    <div class="text-xs tabular-nums" style="color: rgba(255, 255, 255, 0.6);">
                      {seasonSummary(s)}
                    </div>
                    {#each s.reasons as reason (reason)}
                      <div class="text-xs" style="color: rgba(255, 255, 255, 0.78);">
                        • {reason}
                      </div>
                    {/each}
                    {#each s.warnings as warning (warning)}
                      <div class="text-xs" style="color: #fbbf24;">⚠ {warning}</div>
                    {/each}
                  </div>
                  <div class="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      class="admin-btn admin-btn-go admin-btn-sm"
                      disabled={busyKey !== null}
                      onclick={() => link(s, s.profileId, s.player, s.warnings)}
                    >
                      <span class="inline-flex items-center gap-1.5">
                        {#if busyKey === `link:${key}`}
                          <Loader2 size={14} class="animate-spin" />
                        {:else}
                          <Check size={14} />
                        {/if}
                        Approve
                      </span>
                    </button>
                    <button
                      type="button"
                      class="admin-btn admin-btn-neutral admin-btn-sm"
                      disabled={busyKey !== null}
                      onclick={() => reject(s)}
                      title="Not the same player; stop suggesting this"
                    >
                      <span class="inline-flex items-center gap-1.5">
                        {#if busyKey === `reject:${key}`}
                          <Loader2 size={14} class="animate-spin" />
                        {:else}
                          <X size={14} />
                        {/if}
                        Not them
                      </span>
                    </button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </section>

        <section class="admin-card admin-card-pad">
          <div class="admin-section-title">Link by hand</div>
          <div class="admin-hint mt-1 mb-3">
            For an old name nothing on the site points to. Pick the player, then search the unlinked
            names from Seasons 1-4.
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label class="block">
              <div class="admin-field-label">Player</div>
              <CustomSelect
                options={playerOptions}
                value={manualPlayer}
                placeholder="Select player…"
                searchable
                onSelect={(value) => (manualPlayer = value)}
              />
            </label>
            <label class="block">
              <div class="admin-field-label">Old name</div>
              <input
                type="search"
                class="admin-input"
                placeholder="Search unlinked names…"
                bind:value={manualSearch}
              />
            </label>
          </div>
          {#if manualPlayerInfo}
            <div class="mt-2 text-xs" style="color: rgba(255, 255, 255, 0.6);">
              Known as: {manualPlayerInfo.knownNames.join(', ') || '—'}
              {manualPlayerInfo.hasBonus ? '· already has a bonus' : '· no bonus yet'}
            </div>
          {/if}

          {#if manualSearch.trim()}
            {#if manualMatches.length === 0}
              <div class="admin-note mt-3">No unlinked name contains "{manualSearch.trim()}".</div>
            {:else}
              <div class="mt-3 space-y-2">
                {#each manualMatches as name (name.base)}
                  <div class="alias-row">
                    <div class="min-w-0 flex-1">
                      <div class="font-semibold" style="color: var(--text);">
                        "{name.names.join('", "')}"
                      </div>
                      <div class="text-xs tabular-nums" style="color: rgba(255, 255, 255, 0.6);">
                        {seasonSummary(name)}
                      </div>
                    </div>
                    <button
                      type="button"
                      class="admin-btn admin-btn-go admin-btn-sm shrink-0"
                      disabled={!manualPlayerInfo || busyKey !== null}
                      onclick={() =>
                        manualPlayerInfo &&
                        link(name, manualPlayerInfo.profileId, manualPlayerInfo.label)}
                    >
                      <span class="inline-flex items-center gap-1.5">
                        {#if busyKey === `link:${name.base}:${manualPlayer}`}
                          <Loader2 size={14} class="animate-spin" />
                        {:else}
                          <Link2 size={14} />
                        {/if}
                        Link
                      </span>
                    </button>
                  </div>
                {/each}
              </div>
            {/if}
          {/if}
        </section>
      {/if}

      <section class="admin-card admin-card-pad">
        <div class="admin-section-title">Recent decisions</div>
        {#if review.decisions.length === 0}
          <div class="admin-note mt-3">No decisions yet.</div>
        {:else}
          <div class="table-scroll mt-3">
            <table class="min-w-full text-left text-sm">
              <thead>
                <tr class="text-xs uppercase" style="color: rgba(255, 255, 255, 0.75);">
                  <th class="px-3 py-2">Decision</th>
                  <th class="px-3 py-2">Player</th>
                  <th class="px-3 py-2">Old name</th>
                  <th class="px-3 py-2">When</th>
                  <th class="px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {#each review.decisions as d (d.id)}
                  <tr class="admin-divide border-t" style:opacity={d.undone ? 0.5 : 1}>
                    <td class="px-3 py-2">
                      {d.kind === 'linked' ? `Linked (${d.rowsLinked} rows)` : 'Not them'}
                      {#if d.undone}<span class="pill pill-muted ml-1">undone</span>{/if}
                    </td>
                    <td class="px-3 py-2">{d.player}</td>
                    <td class="px-3 py-2">{d.names[0] ?? d.base}</td>
                    <td class="px-3 py-2" style="color: rgba(255, 255, 255, 0.6);">
                      {formatDate(d.at)}
                    </td>
                    <td class="px-3 py-2 text-right">
                      {#if !d.undone}
                        <button
                          type="button"
                          class="admin-btn admin-btn-neutral admin-btn-sm"
                          disabled={busyKey !== null}
                          onclick={() => undo(d)}
                        >
                          <span class="inline-flex items-center gap-1.5">
                            {#if busyKey === `undo:${d.id}`}
                              <Loader2 size={14} class="animate-spin" />
                            {:else}
                              <RotateCcw size={14} />
                            {/if}
                            Undo
                          </span>
                        </button>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </section>
    </div>
  </div>

  <AdminActionConfirmationModal
    open={Boolean(confirmRequest)}
    title={confirmRequest?.title ?? ''}
    message={confirmRequest?.message ?? ''}
    warning={confirmRequest?.warning ?? null}
    tone={confirmRequest?.tone ?? 'default'}
    confirmLabel={confirmRequest?.confirmLabel ?? 'Confirm'}
    onCancel={() => settleConfirm(false)}
    onConfirm={() => settleConfirm(true)}
  />
</PageContainer>

<style>
  .alias-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0.75rem;
    padding: 0.75rem;
    border-radius: 0.5rem;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.02);
  }
  .pill {
    display: inline-block;
    border-radius: 9999px;
    padding: 0.1rem 0.5rem;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
  }
  .pill-good {
    background: rgba(74, 222, 128, 0.12);
    color: var(--good-text);
  }
  .pill-warn {
    background: rgba(251, 191, 36, 0.12);
    color: #fbbf24;
  }
  .pill-muted {
    background: rgba(255, 255, 255, 0.08);
    color: rgba(255, 255, 255, 0.65);
  }
</style>
