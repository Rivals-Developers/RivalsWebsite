<script lang="ts">
  import CustomSelect from '$lib/components/CustomSelect.svelte'
  import { resolve } from '$app/paths'
  import type { CommentReport, ReviewFlag, BugReport } from '$lib/admin/types'

  interface Props {
    reports: CommentReport[]
    reportsLoaded: boolean
    statusFilter: string
    processingReportId: string | null
    onStatusFilterChange: (value: string) => void
    onResolve: (reportId: string) => void
    onDismiss: (reportId: string) => void
    onDeleteComment: (commentId: string, reportId: string) => void
    onBanUser: (profileId: string, name: string) => void
    onUnbanUser: (profileId: string, name: string) => void
    // Data flags: user-submitted "this match/profile looks wrong" reports.
    flags?: ReviewFlag[]
    flagsLoaded?: boolean
    processingFlagId?: string | null
    onResolveFlag?: (flagId: string) => void
    onDismissFlag?: (flagId: string) => void
    // Bug reports: site-wide "something's broken" reports from the global button.
    bugReports?: BugReport[]
    bugReportsLoaded?: boolean
    processingBugReportId?: string | null
    onResolveBugReport?: (reportId: string) => void
    onDismissBugReport?: (reportId: string) => void
  }

  let {
    reports,
    reportsLoaded,
    statusFilter,
    processingReportId,
    onStatusFilterChange,
    onResolve,
    onDismiss,
    onDeleteComment,
    onBanUser,
    onUnbanUser,
    flags = [],
    flagsLoaded = false,
    processingFlagId = null,
    onResolveFlag,
    onDismissFlag,
    bugReports = [],
    bugReportsLoaded = false,
    processingBugReportId = null,
    onResolveBugReport,
    onDismissBugReport,
  }: Props = $props()

  const statusOptions = [
    { value: 'pending', label: 'Pending' },
    { value: 'resolved', label: 'Resolved' },
    { value: 'dismissed', label: 'Dismissed' },
    { value: 'all', label: 'All' },
  ]

  function entityHref(report: CommentReport) {
    const comment = report.comment
    if (!comment) return null
    if (comment.entity_type === 'match') return resolve(`/matches/${comment.entity_id}`)
    if (comment.entity_type === 'season') {
      // Event pages are addressed by code; without one there is nothing to link to.
      return comment.entity_slug ? resolve(`/events/${comment.entity_slug}`) : null
    }
    if (comment.entity_type === 'article') {
      return comment.entity_slug ? resolve(`/articles/${comment.entity_slug}`) : null
    }
    return resolve(`/players/${comment.entity_id}`)
  }

  function flagHref(flag: ReviewFlag) {
    return flag.entity_type === 'match'
      ? resolve(`/matches/${flag.entity_id}`)
      : resolve(`/players/${flag.entity_id}`)
  }

  function isBanned(until: string | null | undefined) {
    if (!until) return false
    const date = new Date(until)
    return Number.isFinite(date.getTime()) && date.getTime() > Date.now()
  }

  function formatDate(value: string) {
    return new Date(value).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }

  function statusStyle(status: string) {
    if (status === 'pending') return 'background: rgba(251,191,36,0.16); color: var(--gold);'
    if (status === 'resolved') return 'background: rgba(74,222,128,0.16); color: var(--good-text);'
    return 'background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.6);'
  }
</script>

<section class="admin-bordered mb-3 p-3">
  <div class="mb-3">
    <div
      class="text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Bug Reports ({bugReports.length})
    </div>
    <p class="mt-1 text-xs" style="color: rgba(255,255,255,0.55);">
      Site-wide bug reports submitted from the "Report a bug" button. Filter above is shared with
      the other lists.
    </p>
  </div>

  {#if !bugReportsLoaded}
    <div class="py-8 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      Loading bug reports...
    </div>
  {:else if bugReports.length === 0}
    <div class="py-8 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      {statusFilter === 'pending'
        ? 'No pending bug reports. Nothing to review.'
        : 'No bug reports match this filter.'}
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-2">
      {#each bugReports as report (report.id)}
        <article
          class="rounded-md border p-3"
          style="border-color: rgba(255,255,255,0.10); background: rgba(0,0,0,0.2);"
        >
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <span
              class="rounded px-2 py-0.5 text-[10px] font-bold uppercase"
              style={statusStyle(report.status)}
            >
              {report.status}
            </span>
            <span class="text-xs" style="color: rgba(255,255,255,0.5);">
              Reported by <strong style="color: rgba(255,255,255,0.75);"
                >{report.reporter.name}</strong
              >
              · {formatDate(report.created_at)}
            </span>
            {#if report.page_path}
              <!-- eslint-disable svelte/no-navigation-without-resolve -- stored arbitrary path -->
              <a
                href={report.page_path}
                class="ml-auto text-xs font-semibold"
                style="color: var(--info);"
                target="_blank"
                rel="noopener noreferrer"
              >
                {report.page_path} →
              </a>
              <!-- eslint-enable svelte/no-navigation-without-resolve -->
            {/if}
          </div>

          <div
            class="rounded p-2 text-xs"
            style="background: rgba(251,191,36,0.07); color: var(--gold-text);"
          >
            <strong>Report:</strong>
            <span class="whitespace-pre-wrap">{report.description}</span>
          </div>

          {#if report.status === 'pending'}
            <div class="mt-3 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-neutral"
                disabled={processingBugReportId === report.id}
                onclick={() => onDismissBugReport?.(report.id)}
              >
                Dismiss
              </button>
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-info"
                disabled={processingBugReportId === report.id}
                onclick={() => onResolveBugReport?.(report.id)}
              >
                {processingBugReportId === report.id ? 'Working...' : 'Mark Resolved'}
              </button>
            </div>
          {/if}
        </article>
      {/each}
    </div>
  {/if}
</section>

<section class="admin-bordered mb-3 p-3">
  <div class="mb-3">
    <div
      class="text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Data Flags ({flags.length})
    </div>
    <p class="mt-1 text-xs" style="color: rgba(255,255,255,0.55);">
      Users flag matches or profiles whose data looks wrong. Fix the data on the linked page, then
      resolve. Filter above is shared with reported comments.
    </p>
  </div>

  {#if !flagsLoaded}
    <div class="py-8 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      Loading flags...
    </div>
  {:else if flags.length === 0}
    <div class="py-8 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      {statusFilter === 'pending'
        ? 'No pending flags. Nothing to review.'
        : 'No flags match this filter.'}
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-2">
      {#each flags as flag (flag.id)}
        <article
          class="rounded-md border p-3"
          style="border-color: rgba(255,255,255,0.10); background: rgba(0,0,0,0.2);"
        >
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <span
              class="rounded px-2 py-0.5 text-[10px] font-bold uppercase"
              style={statusStyle(flag.status)}
            >
              {flag.status}
            </span>
            <span
              class="rounded px-2 py-0.5 text-[10px] font-bold uppercase"
              style="background: rgba(147,197,253,0.14); color: var(--info);"
            >
              {flag.entity_type}
            </span>
            <span class="text-xs" style="color: rgba(255,255,255,0.5);">
              Reported by <strong style="color: rgba(255,255,255,0.75);"
                >{flag.reporter.name}</strong
              >
              · {formatDate(flag.created_at)}
            </span>
            <!-- eslint-disable svelte/no-navigation-without-resolve -- flagHref builds on resolve() -->
            <a
              href={flagHref(flag)}
              class="ml-auto text-xs font-semibold"
              style="color: var(--info);"
              target="_blank"
              rel="noopener noreferrer"
            >
              {flag.entity_label} →
            </a>
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
          </div>

          <div
            class="rounded p-2 text-xs"
            style="background: rgba(251,191,36,0.07); color: var(--gold-text);"
          >
            <strong>What's wrong:</strong>
            {flag.reason}
          </div>

          {#if flag.status === 'pending'}
            <div class="mt-3 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-neutral"
                disabled={processingFlagId === flag.id}
                onclick={() => onDismissFlag?.(flag.id)}
              >
                Dismiss
              </button>
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-info"
                disabled={processingFlagId === flag.id}
                onclick={() => onResolveFlag?.(flag.id)}
              >
                {processingFlagId === flag.id ? 'Working...' : 'Mark Resolved'}
              </button>
            </div>
          {/if}
        </article>
      {/each}
    </div>
  {/if}
</section>

<section class="admin-bordered p-3">
  <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
    <div
      class="text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Reported Comments ({reports.length})
    </div>
    <div class="w-full md:w-48">
      <CustomSelect
        options={statusOptions}
        value={statusFilter}
        compact={true}
        placeholder="Filter by status"
        onSelect={onStatusFilterChange}
      />
    </div>
  </div>

  {#if !reportsLoaded}
    <div class="py-10 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      Loading reports...
    </div>
  {:else if reports.length === 0}
    <div class="py-10 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      {statusFilter === 'pending'
        ? 'No pending reports. Nothing to review.'
        : 'No reports match this filter.'}
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-2">
      {#each reports as report (report.id)}
        {@const href = entityHref(report)}
        {@const banned = isBanned(report.comment?.author?.banned_until)}
        <article
          class="rounded-md border p-3"
          style="border-color: rgba(255,255,255,0.10); background: rgba(0,0,0,0.2);"
        >
          <div class="mb-2 flex flex-wrap items-center gap-2">
            <span
              class="rounded px-2 py-0.5 text-[10px] font-bold uppercase"
              style={statusStyle(report.status)}
            >
              {report.status}
            </span>
            <span class="text-xs" style="color: rgba(255,255,255,0.5);">
              Reported by <strong style="color: rgba(255,255,255,0.75);"
                >{report.reporter.name}</strong
              >
              · {formatDate(report.created_at)}
            </span>
            {#if href}
              <!-- eslint-disable svelte/no-navigation-without-resolve -- entityHref builds on resolve() -->
              <a
                {href}
                class="ml-auto text-xs font-semibold"
                style="color: var(--info);"
                target="_blank"
                rel="noopener noreferrer"
              >
                View in context →
              </a>
              <!-- eslint-enable svelte/no-navigation-without-resolve -->
            {/if}
          </div>

          {#if report.reason}
            <div
              class="mb-2 rounded p-2 text-xs"
              style="background: rgba(251,191,36,0.07); color: var(--gold-text);"
            >
              <strong>Reason:</strong>
              {report.reason}
            </div>
          {/if}

          {#if report.comment}
            <div
              class="rounded p-2"
              style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06);"
            >
              <div class="mb-1 flex flex-wrap items-center gap-2 text-xs">
                <span class="font-semibold" style="color: var(--text);">
                  {report.comment.author.name}
                </span>
                {#if banned}
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                    style="background: rgba(248,113,113,0.18); color: var(--bad-text);"
                  >
                    Banned
                  </span>
                {/if}
                <span style="color: rgba(255,255,255,0.6);">
                  {formatDate(report.comment.created_at)}
                </span>
                {#if report.comment.is_deleted}
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px] font-bold uppercase"
                    style="background: rgba(255,255,255,0.08); color: rgba(255,255,255,0.55);"
                  >
                    Deleted
                  </span>
                {/if}
              </div>
              <p
                class="text-sm whitespace-pre-wrap"
                style="color: rgba(255,255,255,0.78); word-break: break-word;"
              >
                {report.comment.body}
              </p>
            </div>
          {:else}
            <div class="text-xs italic" style="color: rgba(255,255,255,0.6);">
              The reported comment no longer exists.
            </div>
          {/if}

          <div class="mt-3 flex flex-wrap justify-end gap-2">
            {#if report.status === 'pending'}
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-neutral"
                disabled={processingReportId === report.id}
                onclick={() => onDismiss(report.id)}
              >
                Dismiss
              </button>
            {/if}
            {#if report.comment && !report.comment.is_deleted}
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-danger"
                disabled={processingReportId === report.id}
                onclick={() => onDeleteComment(report.comment!.id, report.id)}
              >
                Delete Comment
              </button>
            {/if}
            {#if report.comment}
              {#if banned}
                <button
                  type="button"
                  class="admin-btn admin-btn-sm admin-btn-go"
                  disabled={processingReportId === report.id}
                  onclick={() =>
                    onUnbanUser(report.comment!.author.id, report.comment!.author.name)}
                >
                  Lift Ban
                </button>
              {:else}
                <button
                  type="button"
                  class="admin-btn admin-btn-sm admin-btn-warn"
                  disabled={processingReportId === report.id}
                  onclick={() => onBanUser(report.comment!.author.id, report.comment!.author.name)}
                >
                  Ban from Commenting
                </button>
              {/if}
            {/if}
            {#if report.status === 'pending'}
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-info"
                disabled={processingReportId === report.id}
                onclick={() => onResolve(report.id)}
              >
                {processingReportId === report.id ? 'Working...' : 'Mark Resolved'}
              </button>
            {/if}
          </div>
        </article>
      {/each}
    </div>
  {/if}
</section>
