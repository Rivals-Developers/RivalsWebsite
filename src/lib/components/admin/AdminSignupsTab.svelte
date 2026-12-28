<script lang="ts">
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import AdminRiotAccountsPanel from '#lib/components/admin/AdminRiotAccountsPanel.svelte'
  import { resolve } from '$app/paths'
  import { SIGNUP_RANK_OPTIONS, computePlayerScore, roundRating } from '#lib/signups/formula.ts'
  import { highCapReason } from '#lib/team-balance.ts'
  import { MIN_V26_COMP_GAMES, meetsGamesMinimum } from '#lib/signups/comp-games.ts'
  import type { PlayerSignup, SignupEditState, SignupPerformance } from '#lib/admin/types.ts'

  type BulkImportReport = {
    processed: number
    updated: number
    skipped: number
    failed: number
    stoppedEarly: boolean
    remaining: number
    rows: Array<{ id: string; name: string; outcome: string; detail: string }>
  }

  interface Props {
    signups: PlayerSignup[]
    signupsLoaded: boolean
    statusFilter: string
    editForm: Record<string, SignupEditState>
    processingSignupId: string | null
    onStatusFilterChange: (value: string) => void
    onEditChange: (signupId: string, patch: Partial<SignupEditState>) => void
    /** Signup whose Riot lookup is in flight, or null. */
    riotLookupSignupId?: string | null
    onFetchRiotRank: (signupId: string) => void
    bulkImportRunning?: boolean
    bulkImportReport?: BulkImportReport | null
    /** Rows checked so far in a running bulk import. */
    bulkImportProgress?: {
      done: number
      total: number
      current: string | null
      waitSeconds: number | null
    } | null
    onBulkImport: (overwrite: boolean, skipManual: boolean) => void
    onStopBulkImport: () => void
    onDismissBulkReport: () => void
    onSave: (signupId: string) => void
    onSetStatus: (signupId: string, status: 'pending' | 'approved' | 'rejected') => void
    onDelete: (signupId: string, name: string) => void
    /** Save just the adjustment; null removes it. */
    onSetAdjustment: (signupId: string, adjustment: number | null) => void
    /** Whether they count toward the Immortal-level limit; null goes by the rule. */
    onSetHighCap: (signupId: string, override: boolean | null) => void
    /** An alternate Riot account was approved or rejected. */
    onRiotAccountReviewed?: () => void
  }

  let {
    signups,
    signupsLoaded,
    statusFilter,
    editForm,
    processingSignupId,
    onStatusFilterChange,
    onEditChange,
    riotLookupSignupId = null,
    onFetchRiotRank,
    bulkImportRunning = false,
    bulkImportReport = null,
    bulkImportProgress = null,
    onBulkImport,
    onStopBulkImport,
    onDismissBulkReport,
    onSave,
    onSetStatus,
    onDelete,
    onSetAdjustment,
    onSetHighCap,
    onRiotAccountReviewed,
  }: Props = $props()

  let expandedId = $state<string | null>(null)
  let bulkOverwrite = $state(false)
  let bulkSkipManual = $state(true)

  /** Alts reviewed since the list loaded; a rejected one drops out of the signup. */
  let reviewedAlts = $state<Partial<Record<string, 'approved' | 'rejected'>>>({})
  let reviewingAltId = $state<string | null>(null)
  let altError = $state<string | null>(null)

  function altsFor(signup: PlayerSignup) {
    return (signup.alts ?? [])
      .map((alt) => ({ ...alt, status: reviewedAlts[alt.id] ?? alt.status }))
      .filter((alt) => alt.status !== 'rejected')
  }

  /** The alt that out-scores the main, unless it has since been rejected. */
  function higherAltFor(signup: PlayerSignup) {
    const riotId = signup.alt_check?.higherAlt
    return riotId && altsFor(signup).some((alt) => alt.riotId === riotId) ? riotId : null
  }

  /**
   * The alt the ranks came from, unless it has since been rejected. A signup on
   * an alt is held to that alt, so the main's games warnings no longer apply.
   */
  function usedAltFor(signup: PlayerSignup) {
    const check = signup.alt_check
    if (!check || check.usedRiotId === check.main.riotId) return null
    return altsFor(signup).some((alt) => alt.riotId === check.usedRiotId) ? check.usedRiotId : null
  }

  async function reviewAlt(id: string, status: 'approved' | 'rejected') {
    reviewingAltId = id
    altError = null
    try {
      const res = await fetch('/api/admin/riot-accounts', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, status }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        altError = body?.message ?? `Failed to update account (${res.status}).`
        return
      }
      reviewedAlts[id] = status
      onRiotAccountReviewed?.()
    } finally {
      reviewingAltId = null
    }
  }

  function outcomeStyle(outcome: string) {
    if (outcome === 'updated') return 'background: rgba(74,222,128,0.16); color: var(--good-text);'
    if (outcome === 'failed') return 'background: rgba(248,113,113,0.16); color: var(--bad-text);'
    return 'background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.6);'
  }

  const statusFilterOptions = [
    { value: 'pending', label: 'Pending' },
    { value: 'approved', label: 'Approved' },
    { value: 'rejected', label: 'Rejected' },
    { value: 'all', label: 'All' },
  ]

  const sortOptions = [
    { value: 'newest', label: 'Newest first' },
    { value: 'score', label: 'Highest score' },
  ]

  let sortBy = $state('newest')

  /** Unscored signups go last; ties keep the newest-first order from the API. */
  const sortKey = (signup: PlayerSignup) => effectiveValue(signup) ?? -Number.MAX_VALUE
  const sortedSignups = $derived(
    sortBy === 'score' ? [...signups].sort((a, b) => sortKey(b) - sortKey(a)) : signups
  )

  const rankOptions = [{ value: '', label: '— None —' }, ...SIGNUP_RANK_OPTIONS]

  function stateFor(signup: PlayerSignup): SignupEditState {
    return (
      editForm[signup.id] ?? {
        displayName: signup.display_name ?? '',
        discordHandle: discordFor(signup) ?? '',
        currentRank: signup.current_rank ?? '',
        peakRank: signup.peak_rank ?? '',
        manualAdjustment: Number(signup.manual_adjustment ?? 0)
          ? String(signup.manual_adjustment)
          : '',
      }
    )
  }

  /**
   * Live score from the edited ranks, so an admin sees the effect before
   * saving. The adjustment shown is the applied one, not the draft in the box.
   */
  function scoreFor(signup: PlayerSignup, state: SignupEditState) {
    const score = computePlayerScore({
      currentRank: state.currentRank || null,
      peakRank: state.peakRank || null,
      performance: signup.performance,
      scale: signup.scale,
    })
    const adjustment = Number(signup.manual_adjustment ?? 0)
    return {
      ...score,
      adjustment,
      final: score.total == null ? null : roundRating(score.total + adjustment),
    }
  }

  /** The choices for the Immortal-level limit, with what the rule alone would decide. */
  function highCapOptions(peakRank: string, performanceScore: number | null) {
    const auto = highCapReason(peakRank, performanceScore) ? 'counts' : "doesn't count"
    return [
      { value: 'auto', label: `Automatic (${auto})` },
      { value: 'yes', label: 'Always counts' },
      { value: 'no', label: 'Never counts' },
    ]
  }

  const highCapValue = (signup: PlayerSignup) =>
    signup.high_cap_override == null ? 'auto' : signup.high_cap_override ? 'yes' : 'no'

  const fmt = (n: number | null, digits = 2) => (n == null ? '—' : n.toFixed(digits))

  /** "+0.40 SD vs league · S3 835 + S4 469 rounds": what the performance score is built on. */
  function performanceLabel(p: SignupPerformance) {
    const sign = p.perf < 0 ? '−' : '+'
    const rounds = p.seasons.map((s) => `${s.code.replace(/^rivals/, 'S')} ${s.rounds}`).join(' + ')
    return `${sign}${Math.abs(p.perf).toFixed(2)} SD vs league · ${rounds} rounds`
  }
  const signed = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(2)}`

  /** The handle on the signup, else the Discord name the player logged in with. */
  function discordFor(signup: PlayerSignup) {
    return signup.discord_handle || signup.profile.discord_username || null
  }

  function statusStyle(status: string) {
    if (status === 'pending') return 'background: rgba(251,191,36,0.16); color: var(--gold);'
    if (status === 'approved') return 'background: rgba(74,222,128,0.16); color: var(--good-text);'
    return 'background: rgba(248,113,113,0.16); color: var(--bad-text);'
  }

  function effectiveValue(signup: PlayerSignup) {
    if (signup.manual_value_override != null) return signup.manual_value_override
    if (signup.computed_value == null) return null
    return roundRating(Number(signup.computed_value) + Number(signup.manual_adjustment ?? 0))
  }
</script>

<!-- Waits for the signups, or alts reviewed inside them would flash up here first. -->
{#if signupsLoaded}
  <AdminRiotAccountsPanel
    onReviewed={onRiotAccountReviewed}
    hiddenProfileIds={signups.map((s) => s.profile_id)}
  />
{/if}

<section class="admin-bordered p-3">
  <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
    <div
      class="text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Player Signups ({signups.length})
    </div>
    <div class="flex w-full flex-wrap gap-2 md:w-auto">
      <div class="w-full md:w-48">
        <CustomSelect
          options={sortOptions}
          value={sortBy}
          compact={true}
          placeholder="Sort by"
          onSelect={(value) => (sortBy = value)}
        />
      </div>
      <div class="w-full md:w-48">
        <CustomSelect
          options={statusFilterOptions}
          value={statusFilter}
          compact={true}
          placeholder="Filter by status"
          onSelect={onStatusFilterChange}
        />
      </div>
    </div>
  </div>

  <!-- Bulk import: one pass over the filtered list instead of row-by-row. -->
  <div
    class="mb-3 rounded-md p-3"
    style="background: rgba(0,0,0,0.2); border: 1px solid rgba(255,255,255,0.10);"
  >
    <div class="flex flex-wrap items-center gap-2">
      <span
        class="text-[10px] font-bold tracking-wide uppercase"
        style="color: rgba(255,255,255,0.6);"
      >
        Bulk fill
      </span>
      <button
        type="button"
        class="admin-btn admin-btn-sm admin-btn-info"
        disabled={bulkImportRunning}
        title="Fetch current rank, peak since V26 Act 1 and V26 games for every signup in this filter"
        onclick={() => onBulkImport(bulkOverwrite, bulkSkipManual)}
      >
        Ranks from Riot
      </button>
      {#if bulkImportRunning}
        <button
          type="button"
          class="admin-btn admin-btn-sm admin-btn-neutral"
          title="Stop after the current batch; rows already filled stay saved"
          onclick={onStopBulkImport}
        >
          Stop
        </button>
      {/if}
      <a
        href={resolve('/signup')}
        class="admin-btn admin-btn-sm admin-btn-accent"
        title="Approved players' ratings live on the signup page; before any approval admins see a preview there"
      >
        Ratings list →
      </a>

      <label class="ml-auto flex items-center gap-2 text-xs" style="color: rgba(255,255,255,0.72);">
        <input type="checkbox" bind:checked={bulkOverwrite} disabled={bulkImportRunning} />
        Overwrite existing values
      </label>
      {#if bulkOverwrite}
        <label
          class="flex items-center gap-2 text-xs"
          style="color: rgba(255,255,255,0.72);"
          title="Players with a manual adjustment or override keep their ranks; blanks are still filled"
        >
          <input type="checkbox" bind:checked={bulkSkipManual} disabled={bulkImportRunning} />
          Skip manually adjusted
        </label>
      {/if}
    </div>

    {#if bulkImportRunning}
      <div class="mt-3">
        <div class="flex flex-wrap items-baseline justify-between gap-2 text-xs">
          <span style="color: rgba(255,255,255,0.82);">
            {#if !bulkImportProgress}
              Loading signups…
            {:else if bulkImportProgress.waitSeconds != null}
              <span style="color: var(--gold);">
                Rate limited — resuming in {bulkImportProgress.waitSeconds}s
              </span>
            {:else if bulkImportProgress.current}
              Checking <strong>{bulkImportProgress.current}</strong>
            {:else}
              Working…
            {/if}
          </span>
          {#if bulkImportProgress}
            <span class="tabular-nums" style="color: rgba(255,255,255,0.72);">
              <strong style="color: rgba(255,255,255,0.9);">{bulkImportProgress.done}</strong>
              / {bulkImportProgress.total}
            </span>
          {/if}
        </div>
        <div
          class="mt-1.5 h-1.5 overflow-hidden rounded-full"
          style="background: rgba(255,255,255,0.08);"
          role="progressbar"
          aria-label="Bulk fill progress"
          aria-valuemin={0}
          aria-valuemax={bulkImportProgress?.total ?? 0}
          aria-valuenow={bulkImportProgress?.done ?? 0}
        >
          <div
            class="h-full rounded-full transition-[width] duration-300"
            style="background: #d8b4fe; width: {bulkImportProgress && bulkImportProgress.total > 0
              ? (bulkImportProgress.done / bulkImportProgress.total) * 100
              : 0}%;"
          ></div>
        </div>
      </div>
    {/if}

    <p class="mt-2 text-[11px]" style="color: rgba(255,255,255,0.6);">
      {#if bulkImportRunning}
        Running — Riot lookups are paced to stay under the API's rate limit (about 30 a minute), so
        a few hundred players take several minutes. Leave this tab open.
      {:else}
        Applies to the <strong style="color: rgba(255,255,255,0.82);">{statusFilter}</strong> filter and
        saves directly. Rows that already have values are skipped unless overwrite is on (manually adjusted
        players stay skipped if "Skip manually adjusted" is ticked), and a manual override is never touched.
      {/if}
    </p>
  </div>

  {#if bulkImportReport}
    <div
      class="mb-3 rounded-md p-3"
      style="background: rgba(120,67,145,0.08); border: 1px solid rgba(120,67,145,0.28);"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-xs font-semibold" style="color: rgba(255,255,255,0.85);">
          {bulkImportReport.updated} updated · {bulkImportReport.skipped} skipped · {bulkImportReport.failed}
          failed
          {#if bulkImportReport.stoppedEarly && !bulkImportRunning}
            <span style="color: var(--gold);">
              · stopped with {bulkImportReport.remaining} left, run again to continue
            </span>
          {/if}
        </span>
        <button
          type="button"
          class="admin-btn admin-btn-sm admin-btn-neutral"
          onclick={onDismissBulkReport}
        >
          Dismiss
        </button>
      </div>

      {#if bulkImportReport.rows.length > 0}
        <ul class="mt-2 max-h-56 overflow-y-auto text-[11px]">
          {#each bulkImportReport.rows as row (row.id)}
            <li class="flex flex-wrap items-baseline gap-2 py-0.5">
              <span
                class="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                style={outcomeStyle(row.outcome)}
              >
                {row.outcome}
              </span>
              <span style="color: rgba(255,255,255,0.82);">{row.name}</span>
              <span style="color: rgba(255,255,255,0.6);">{row.detail}</span>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}

  {#if !signupsLoaded}
    <div class="py-10 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      Loading signups...
    </div>
  {:else if signups.length === 0}
    <div class="py-10 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      No signups match this filter.
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-2">
      {#each sortedSignups as signup (signup.id)}
        {const state = $derived(stateFor(signup))}
        {const score = $derived(scoreFor(signup, state))}
        {const isExpanded = $derived(expandedId === signup.id)}
        {const alts = $derived(altsFor(signup))}
        {const higherAlt = $derived(higherAltFor(signup))}
        {const usedAlt = $derived(usedAltFor(signup))}
        {const pendingAlts = $derived(alts.filter((alt) => alt.status === 'pending').length)}
        <article
          class="rounded-md border"
          style="border-color: rgba(255,255,255,0.10); background: rgba(0,0,0,0.2);"
        >
          <button
            type="button"
            class="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 p-3 text-left sm:flex-nowrap"
            style="cursor: pointer;"
            onclick={() => (expandedId = isExpanded ? null : signup.id)}
          >
            <span
              class="inline-block text-xs"
              style="color: rgba(255,255,255,0.5); transform: rotate({isExpanded
                ? '90deg'
                : '0deg'});">▶</span
            >
            <span
              class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
              style={statusStyle(signup.status)}
            >
              {signup.status}
            </span>
            <span
              class="min-w-0 flex-1 basis-40 truncate text-sm font-semibold"
              style="color: var(--text);"
            >
              {signup.display_name ?? signup.profile.name}
              {#if signup.current_rank}
                <span style="color: rgba(255,255,255,0.5);"> · {signup.current_rank}</span>
              {/if}
            </span>
            {#if pendingAlts > 0}
              <span
                class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                style="background: rgba(147,197,253,0.16); color: var(--info);"
                title="Expand this signup to approve or reject"
              >
                {pendingAlts} pending {pendingAlts === 1 ? 'alt' : 'alts'}
              </span>
            {/if}
            {#if usedAlt}
              <span
                class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                style="background: rgba(134,239,172,0.14); color: var(--good-text);"
                title="Ranks come from the alt {usedAlt}{usedAlt === higherAlt
                  ? ', which ranks higher than the main'
                  : ' (the main is short of V26 games)'}"
              >
                Using alt
              </span>
            {:else if higherAlt}
              <span
                class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                style="background: rgba(251,191,36,0.16); color: var(--gold);"
                title="{higherAlt} has a higher base score than the main account"
              >
                Alt higher
              </span>
            {/if}
            {#if usedAlt}
              <!-- On an alt, the main's V26 games no longer matter. -->
            {:else if signup.v26_comp_games == null}
              <span
                class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                style="background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.6);"
                title="V26 games not checked yet. Run Ranks from Riot, or Fetch rank from Riot on this signup."
              >
                Games unchecked
              </span>
            {:else if !meetsGamesMinimum(signup.v26_comp_games)}
              <span
                class="rounded px-2 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                style="background: rgba(248,113,113,0.16); color: var(--bad-text); font-variant-numeric: tabular-nums;"
                title="Needs {MIN_V26_COMP_GAMES} V26 competitive games on the main account"
              >
                ⚠ {signup.v26_comp_games}/{MIN_V26_COMP_GAMES} V26 games
              </span>
            {/if}
            {#if effectiveValue(signup) != null}
              <span
                class="rounded px-2 py-0.5 text-xs font-bold whitespace-nowrap"
                style="background: rgba(120,67,145,0.2); color: #d8b4fe; font-variant-numeric: tabular-nums;"
              >
                {effectiveValue(signup)}
                {#if signup.manual_value_override != null}
                  <span style="opacity: 0.7;"> (manual)</span>
                {:else if Number(signup.manual_adjustment ?? 0) !== 0}
                  <span style="opacity: 0.7;"> (adj)</span>
                {/if}
              </span>
            {/if}
          </button>

          {#if isExpanded}
            <div class="px-3 pb-3">
              <!-- Submitted info -->
              <div class="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                <a
                  href={resolve(`players/${signup.profile.id}`)}
                  class="font-semibold"
                  style="color: var(--info);"
                >
                  View profile →
                </a>
                {#if discordFor(signup)}
                  <span style="color: rgba(255,255,255,0.6);">
                    Discord: <strong style="color: rgba(255,255,255,0.85);"
                      >{discordFor(signup)}</strong
                    >
                  </span>
                {/if}
                <span style="color: rgba(255,255,255,0.6);">
                  Submitted {new Date(signup.created_at).toLocaleDateString()}
                </span>
                {#if signup.v26_comp_games != null}
                  <span style="color: rgba(255,255,255,0.6);">
                    V26 comp games: <strong
                      style="color: {usedAlt || meetsGamesMinimum(signup.v26_comp_games)
                        ? 'rgba(255,255,255,0.85)'
                        : 'var(--bad-text)'};">{signup.v26_comp_games}</strong
                    >
                    {#if signup.v26_comp_games_account}
                      on {signup.v26_comp_games_account}
                    {/if}
                  </span>
                {/if}
              </div>

              <!-- Tracker links to verify by eye, beside the lookup that fills the ranks. -->
              <div class="mb-3 flex flex-wrap items-center gap-2">
                {#each signup.tracker_links ?? [] as link (link.url)}
                  <!-- External tracker URLs, not app routes -->
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="admin-btn admin-btn-sm {link.riotIdNotFound
                      ? 'admin-btn-warn'
                      : 'admin-btn-info'}"
                    title={link.riotIdNotFound
                      ? 'Riot has no account by this Riot ID (renamed, or a typo), so it was not added as an alt'
                      : undefined}
                  >
                    {link.label}{link.riotIdNotFound ? ' · not found' : ''} ↗
                  </a>
                {/each}
                <button
                  type="button"
                  class="admin-btn admin-btn-sm admin-btn-info"
                  disabled={riotLookupSignupId === signup.id}
                  title="Look up by the player's linked Riot account, or the Riot ID on the signup"
                  onclick={() => onFetchRiotRank(signup.id)}
                >
                  {riotLookupSignupId === signup.id ? 'Looking up...' : 'Fetch rank from Riot'}
                </button>
                {#if signup.riot_tag}
                  <span class="text-[11px]" style="color: rgba(255,255,255,0.64);">
                    {signup.display_name}#{signup.riot_tag}
                  </span>
                {:else}
                  <span class="text-[11px]" style="color: var(--gold);">
                    No tagline on this signup — the lookup needs a linked Riot account.
                  </span>
                {/if}
              </div>

              <!-- Main against alts: games since V26 Act 1 and rank score, before performance. -->
              {#if signup.alt_check || alts.length > 0}
                <ul
                  class="mb-3 rounded-md p-2 text-[11px]"
                  style="background: rgba(0,0,0,0.2); color: rgba(255,255,255,0.72); font-variant-numeric: tabular-nums;"
                >
                  {#if signup.alt_check}
                    {const main = $derived(signup.alt_check.main)}
                    <li class="flex flex-wrap items-center gap-x-2 py-0.5">
                      <strong style="color: rgba(255,255,255,0.85);">{main.riotId}</strong>
                      <span>main</span>
                      <span>{main.games} games</span>
                      <span>{main.currentRank ?? '—'} / {main.peakRank ?? '—'}</span>
                      <span>base {fmt(main.baseScore)}</span>
                      {#if main.riotId === signup.alt_check.usedRiotId}
                        <span style="color: var(--good-text);">ranks from this account</span>
                      {/if}
                    </li>
                  {/if}
                  {#each alts as alt (alt.id)}
                    {const checked = $derived(
                      signup.alt_check?.alts.find((a) => a.riotId === alt.riotId)
                    )}
                    <li class="flex flex-wrap items-center gap-x-2 py-0.5">
                      <strong style="color: rgba(255,255,255,0.85);">{alt.riotId}</strong>
                      <span>alt</span>
                      {#if checked}
                        <span>{checked.games} games</span>
                        <span>{checked.currentRank ?? '—'} / {checked.peakRank ?? '—'}</span>
                        <span>base {fmt(checked.baseScore)}</span>
                      {:else}
                        <span>not checked yet</span>
                      {/if}
                      {#if alt.riotId === signup.alt_check?.usedRiotId}
                        <span style="color: var(--good-text);">ranks from this account</span>
                      {/if}
                      {#if alt.riotId === higherAlt}
                        <span style="color: var(--gold);">higher than main</span>
                      {/if}
                      {#if alt.status === 'pending'}
                        <span class="ml-auto flex gap-1">
                          <button
                            type="button"
                            class="admin-btn admin-btn-sm admin-btn-danger"
                            disabled={reviewingAltId === alt.id}
                            onclick={() => reviewAlt(alt.id, 'rejected')}
                          >
                            Reject alt
                          </button>
                          <button
                            type="button"
                            class="admin-btn admin-btn-sm admin-btn-go"
                            disabled={reviewingAltId === alt.id}
                            onclick={() => reviewAlt(alt.id, 'approved')}
                          >
                            Approve alt
                          </button>
                        </span>
                      {/if}
                    </li>
                  {/each}
                  {#if altError}
                    <li style="color: var(--bad-text);">{altError}</li>
                  {/if}
                </ul>
              {/if}

              <!-- Editable fields -->
              <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
                <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                  Display Name
                  <input
                    value={state.displayName}
                    class="admin-input mt-1"
                    oninput={(e) =>
                      onEditChange(signup.id, {
                        displayName: (e.currentTarget as HTMLInputElement).value,
                      })}
                  />
                </label>
                <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                  Discord
                  <input
                    value={state.discordHandle}
                    class="admin-input mt-1"
                    oninput={(e) =>
                      onEditChange(signup.id, {
                        discordHandle: (e.currentTarget as HTMLInputElement).value,
                      })}
                  />
                </label>
              </div>

              <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                  Current Rank
                  <div class="mt-1">
                    <CustomSelect
                      options={rankOptions}
                      value={state.currentRank}
                      compact={true}
                      placeholder="None"
                      onSelect={(value) => onEditChange(signup.id, { currentRank: value })}
                    />
                  </div>
                </label>
                <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                  Peak Rank
                  <div class="mt-1">
                    <CustomSelect
                      options={rankOptions}
                      value={state.peakRank}
                      compact={true}
                      placeholder="None"
                      onSelect={(value) => onEditChange(signup.id, { peakRank: value })}
                    />
                  </div>
                </label>
              </div>

              <!-- Score breakdown and adjustment -->
              <div
                class="mt-3 flex flex-wrap items-end justify-between gap-3 rounded-md p-3"
                style="background: rgba(120,67,145,0.08); border: 1px solid rgba(120,67,145,0.28);"
              >
                <div
                  class="flex flex-col gap-1 text-[11px]"
                  style="color: rgba(255,255,255,0.64); font-variant-numeric: tabular-nums;"
                >
                  <span>
                    0.35 × {fmt(score.currentPoints, 0)} + 0.65 × {fmt(score.peakPoints, 0)}
                    = {fmt(score.weightedRankScore)}
                  </span>
                  <span>
                    Performance {fmt(score.performanceScore)}
                    {#if signup.performance}
                      ({performanceLabel(signup.performance)})
                    {:else}
                      (no Season 3/4 stats: rank average, capped at rank)
                    {/if}
                  </span>
                  <span>
                    0.75 × {fmt(score.weightedRankScore)} + 0.25 × {fmt(score.performanceScore)}
                    {#if score.adjustment !== 0}
                      · Adjustment {signed(score.adjustment)}
                    {/if}
                  </span>
                  <span class="text-sm font-bold" style="color: #d8b4fe;">
                    {#if score.final == null}
                      No score — needs both ranks
                    {:else}
                      Score {fmt(score.final)}
                    {/if}
                  </span>
                </div>

                <div class="flex items-end gap-2">
                  <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                    Manual adjustment
                    <input
                      type="number"
                      step="any"
                      value={state.manualAdjustment}
                      class="admin-input mt-1 w-28"
                      placeholder="0"
                      oninput={(e) =>
                        onEditChange(signup.id, {
                          manualAdjustment: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>
                  <button
                    type="button"
                    class="admin-btn admin-btn-sm admin-btn-info"
                    disabled={processingSignupId === signup.id ||
                      state.manualAdjustment.trim() === '' ||
                      Number(state.manualAdjustment) === score.adjustment}
                    onclick={() => onSetAdjustment(signup.id, Number(state.manualAdjustment))}
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    class="admin-btn admin-btn-sm admin-btn-danger"
                    disabled={processingSignupId === signup.id || score.adjustment === 0}
                    onclick={() => onSetAdjustment(signup.id, null)}
                  >
                    Remove
                  </button>
                </div>

                <!-- Not a <label>: a click on an option would also click the trigger and reopen it. -->
                <div
                  role="group"
                  aria-label="Immortal-level limit"
                  class="w-full text-xs sm:w-64"
                  style="color: rgba(255,255,255,0.82);"
                >
                  Immortal-level limit
                  <div class="mt-1">
                    <!-- Remounts once a save ends, so a failed one shows the saved choice again. -->
                    {#key processingSignupId === signup.id}
                      <CustomSelect
                        options={highCapOptions(state.peakRank, score.performanceScore)}
                        value={highCapValue(signup)}
                        compact={true}
                        disabled={processingSignupId === signup.id}
                        onSelect={(value) =>
                          onSetHighCap(signup.id, value === 'auto' ? null : value === 'yes')}
                      />
                    {/key}
                  </div>
                </div>
              </div>

              <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  class="admin-btn admin-btn-sm admin-btn-danger"
                  disabled={processingSignupId === signup.id}
                  onclick={() => onDelete(signup.id, signup.display_name ?? signup.profile.name)}
                >
                  Delete
                </button>
                <div class="flex flex-wrap gap-2">
                  <button
                    type="button"
                    class="admin-btn admin-btn-sm admin-btn-info"
                    disabled={processingSignupId === signup.id}
                    onclick={() => onSave(signup.id)}
                  >
                    {processingSignupId === signup.id ? 'Saving...' : 'Save'}
                  </button>
                  {#if signup.status !== 'rejected'}
                    <button
                      type="button"
                      class="admin-btn admin-btn-sm admin-btn-danger"
                      disabled={processingSignupId === signup.id}
                      onclick={() => onSetStatus(signup.id, 'rejected')}
                    >
                      Reject
                    </button>
                  {/if}
                  {#if signup.status === 'approved'}
                    <button
                      type="button"
                      class="admin-btn admin-btn-sm admin-btn-neutral"
                      disabled={processingSignupId === signup.id}
                      title="Move back to pending without rejecting"
                      onclick={() => onSetStatus(signup.id, 'pending')}
                    >
                      Unapprove
                    </button>
                  {:else}
                    <button
                      type="button"
                      class="admin-btn admin-btn-sm admin-btn-go"
                      disabled={processingSignupId === signup.id}
                      onclick={() => onSetStatus(signup.id, 'approved')}
                    >
                      Approve
                    </button>
                  {/if}
                </div>
              </div>
            </div>
          {/if}
        </article>
      {/each}
    </div>
  {/if}
</section>
