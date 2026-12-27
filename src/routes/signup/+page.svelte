<script lang="ts">
  import '#lib/styles/admin.css'
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import { ClipboardList, Plus, X, Lock, Info, ChevronDown, Search } from '@lucide/svelte'
  import { resolve } from '$app/paths'
  import DiscordIcon from '#lib/components/icons/DiscordIcon.svelte'
  import { fromAction } from 'svelte/attachments'
  import { enhance } from '$app/forms'
  import { untrack } from 'svelte'
  import { formatMatchTime } from '#lib/format/match-time.ts'
  import {
    capTagText,
    HIGH_SCORE_THRESHOLD,
    type HighCapReason,
    MAX_IMMORTAL_PLAYERS,
    TEAM_MAX_HIGH_TOTAL,
  } from '#lib/team-balance.ts'

  let { data, form }: PageProps = $props()

  const signup = $derived(data.signup)
  const signupSeason = $derived(data.signupSeason)
  const isApproved = $derived(data.signup?.status === 'approved')
  const isLocked = $derived(isApproved)

  /**
   * Signed-out visitors see the real form behind a prompt rather than being
   * redirected away, so they can tell what they are being asked to sign in for.
   * Dismissing it leaves the form inert — the server rejects the post anyway.
   */
  const signedIn = $derived(data.signedIn !== false)
  let signInPromptOpen = $state(false)

  $effect(() => {
    if (!signedIn) signInPromptOpen = true
  })

  type LinkRow = { label: string; url: string }

  /**
   * Seed the form once from an existing signup. These are a snapshot: while the
   * form is open the fields belong to the user, not to later load data.
   */
  const seed = untrack(() => ({
    // Prefill from the existing signup, then fall back to the profile so a
    // returning player does not retype details the site already knows.
    riotId: data.signup?.display_name ?? data.profile.riot_name ?? '',
    riotTag: data.signup?.riot_tag ?? data.profile.riot_tag ?? '',
    discordHandle: data.signup?.discord_handle ?? data.profile.discord_handle ?? '',
    trackerLinks: ((data.signup?.tracker_links as LinkRow[] | undefined)?.length
      ? [...(data.signup!.tracker_links as LinkRow[])]
      : [{ label: '', url: data.profile.tracker_url ?? '' }]) as LinkRow[],
  }))

  let riotId = $state(seed.riotId)
  let riotTag = $state(seed.riotTag)
  let discordHandle = $state(seed.discordHandle)
  let trackerLinks = $state<LinkRow[]>(seed.trackerLinks)

  let submitting = $state(false)
  let withdrawing = $state(false)

  const canSubmit = $derived(
    riotId.trim().length >= 3 &&
      /^[A-Za-z0-9]{3,5}$/.test(riotTag.trim()) &&
      // Stripped of a leading @, the same way the server normalises it.
      discordHandle.trim().replace(/^@+/, '').length > 0 &&
      trackerLinks.some((l) => l.url.trim().length > 0)
  )

  function addLink() {
    if (trackerLinks.length >= data.maxTrackerLinks) return
    trackerLinks = [...trackerLinks, { label: '', url: '' }]
  }

  function removeLink(index: number) {
    trackerLinks = trackerLinks.filter((_, i) => i !== index)
    if (trackerLinks.length === 0) trackerLinks = [{ label: '', url: '' }]
  }

  /** Approved players' ratings; admin-only until the first signup is approved. */
  const ratings = $derived(data.ratings)
  /** The list starts collapsed; the head's button opens it. */
  let listOpen = $state(false)
  let ratingsQuery = $state('')
  const ratingRows = $derived.by(() => {
    const rows = (ratings?.rows ?? []).map((row, i) => ({ ...row, place: i + 1 }))
    const q = ratingsQuery.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (r) => r.riotId?.toLowerCase().includes(q) || r.discord?.toLowerCase().includes(q)
    )
  })

  /** The cap's numbers and the most-Immortals rule go public when the calculator opens. */
  const capPublic = $derived(data.capPublic === true)

  /** The rating column's tag; before the cap is announced, only the Immortal-level limit shows. */
  function rowTag(row: { immortalPeak: string | null; highReason: HighCapReason | null }) {
    const tag = capTagText(row.immortalPeak, row.highReason)
    if (!tag || (!tag.high && !capPublic)) return null
    return tag
  }

  /** When ratings go public, as "Sun, Dec 13, 3:00 PM EST"; null once released or unset. */
  const releaseLabel = $derived(
    data.ratingsReleaseAt && Date.parse(data.ratingsReleaseAt) > Date.now()
      ? formatMatchTime(data.ratingsReleaseAt, '')
      : null
  )

  const ratingFmt = (n: number | null | undefined) =>
    n == null || !Number.isFinite(Number(n)) ? null : Number(n).toFixed(2)

  const statusCopy: Record<string, string> = {
    pending: 'Waiting for an admin to review your details.',
    approved: 'You are registered for this season.',
    rejected: 'An admin could not approve this. See their note below.',
  }
</script>

<svelte:head><title>Player Signup</title></svelte:head>

{#snippet ratingCell(row: {
  score: number | null
  immortalPeak: string | null
  highReason: HighCapReason | null
})}
  {const tag = $derived(rowTag(row))}
  {#if tag}<span class={['su-tag', { 'su-tag-high': tag.high }]}>{tag.text}</span>{/if}
  <span class="su-score">{ratingFmt(row.score) ?? '—'}</span>
{/snippet}

<PageContainer>
  <div class="page-content-narrow py-6">
    <div class="sheet">
      <header class="su-head">
        <div class="su-head-text">
          <h1 class="su-title">Player Signup</h1>
          <p class="su-sub">
            {signupSeason
              ? `Registering for ${signupSeason.name}`
              : 'Registration is currently closed'}
          </p>
        </div>
        {#if signupSeason && signup}
          <span class="su-pill su-pill-{signup.status}"
            >{signup.status[0].toUpperCase() + signup.status.slice(1)}</span
          >
        {/if}
      </header>

      {#if !signupSeason}
        <div class="su-closed">
          <ClipboardList size={22} class="su-closed-icon" />
          <p class="su-closed-title">Signups are closed</p>
          <p class="su-closed-text">Check back when the next season opens.</p>
        </div>
      {:else}
        <!-- Current status -->
        {#if signup}
          <section class={['su-status', { 'su-status-approved': isApproved }]}>
            <p class="su-status-copy">{statusCopy[signup.status] ?? ''}</p>

            {#if isApproved}
              <div class="su-assigned">
                <span class="su-assigned-label">Your rating</span>
                <span class="su-assigned-value"
                  >{ratingFmt(signup.assigned_value) ??
                    (releaseLabel ? `Released ${releaseLabel}` : 'Not yet set')}</span
                >
              </div>
            {/if}

            {#if signup.admin_notes}
              <div class="su-admin-note">
                <Info size={14} class="su-inline-icon" />
                <span>{signup.admin_notes}</span>
              </div>
            {/if}
          </section>
        {/if}

        {#if form?.success}
          <div class="su-banner su-banner-success">{form.message}</div>
        {:else if form?.message}
          <div class="su-banner su-banner-error">{form.message}</div>
        {/if}

        {#if isLocked}
          <div class="su-banner su-banner-locked">
            <Lock size={15} class="su-inline-icon" />
            <div>
              <strong>Your signup is locked.</strong>
              Approved signups can't be edited or withdrawn. Message an admin if your Riot ID, Discord,
              or tracker links need updating.
            </div>
          </div>

          <!-- Read-only summary -->
          <section class="sheet-section">
            <div class="sheet-head"><h2 class="sheet-title">Submitted details</h2></div>
            <div class="sheet-body">
              <dl class="su-summary">
                <dt>Riot ID</dt>
                <dd>
                  {#if signup?.display_name}
                    {signup.display_name}{#if signup.riot_tag}<span class="su-summary-tag"
                        >#{signup.riot_tag}</span
                      >{/if}
                  {:else}
                    —
                  {/if}
                </dd>
                <dt>Discord</dt>
                <dd>{signup?.discord_handle ?? '—'}</dd>
                <dt>Trackers</dt>
                <dd>
                  {#if (signup?.tracker_links ?? []).length > 0}
                    <div class="su-summary-links">
                      {#each signup?.tracker_links ?? [] as link (link.url)}
                        <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a
                        >
                      {/each}
                    </div>
                  {:else}
                    —
                  {/if}
                </dd>
              </dl>
            </div>
          </section>
        {:else}
          <form
            method="POST"
            action="?/submit"
            {@attach fromAction(enhance, () => () => {
              submitting = true
              return async ({ update }) => {
                await update({ reset: false })
                submitting = false
              }
            })}
          >
            <section class="sheet-section">
              <div class="sheet-head"><h2 class="sheet-title">Who you are</h2></div>
              <div class="sheet-body su-fields">
                <div class="su-field">
                  <span class="su-label">Riot ID <span class="su-required">*</span></span>
                  <div class="su-riot-row">
                    <input
                      name="riotId"
                      bind:value={riotId}
                      class="su-input"
                      placeholder="YourName"
                      required
                      minlength="3"
                      maxlength="24"
                      disabled={submitting}
                      aria-label="Riot ID name"
                    />
                    <span class="su-hash">#</span>
                    <input
                      name="riotTag"
                      bind:value={riotTag}
                      class="su-input su-input-tag"
                      placeholder="NA1"
                      required
                      minlength="3"
                      maxlength="5"
                      disabled={submitting}
                      aria-label="Riot ID tagline"
                    />
                  </div>
                  <span class="su-hint">
                    Both parts of your in-game Riot ID. This is your identity across rosters, stats,
                    and match pages, and is what an admin uses to look up your rank.
                  </span>
                </div>

                <label class="su-field">
                  <span class="su-label">Discord <span class="su-required">*</span></span>
                  <input
                    name="discordHandle"
                    bind:value={discordHandle}
                    class="su-input"
                    placeholder="yourname"
                    required
                    maxlength="64"
                    disabled={submitting}
                  />
                  <span class="su-hint">
                    {#if data.profile.discord_handle && !data.signup}
                      Filled in from your Discord login — edit it if you use a different handle.
                    {:else}
                      Shown on your player profile once approved, so captains can reach you.
                    {/if}
                  </span>
                </label>
              </div>
            </section>

            <section class="sheet-section">
              <div class="sheet-head">
                <h2 class="sheet-title">Tracker links <span class="su-required">*</span></h2>
              </div>
              <div class="sheet-body">
                <p class="su-intro">
                  An admin uses these to verify your rank and set your rating. Add at least one.
                  {#if data.profile.tracker_url && !data.signup}
                    Your profile's tracker is filled in — add any alt accounts below.
                  {/if}
                </p>

                <div class="su-links">
                  {#each trackerLinks as link, index (index)}
                    <div class="su-link-row">
                      <input
                        name="trackerUrl"
                        bind:value={link.url}
                        class="su-input"
                        placeholder="https://tracker.gg/valorant/profile/..."
                        type="url"
                        aria-label="Tracker link {index + 1}"
                        disabled={submitting}
                      />
                      {#if trackerLinks.length > 1}
                        <button
                          type="button"
                          class="su-link-remove"
                          aria-label="Remove link"
                          onclick={() => removeLink(index)}
                        >
                          <X size={14} />
                        </button>
                      {/if}
                    </div>
                  {/each}
                </div>

                {#if trackerLinks.length < data.maxTrackerLinks}
                  <button type="button" class="su-add-link" onclick={addLink}>
                    <Plus size={13} /> Add another link
                  </button>
                {/if}
              </div>
            </section>

            <footer class="su-foot">
              <p class="su-foot-note">
                <Info size={13} class="su-inline-icon" />
                <span>
                  Your rank and rating are set by an admin after reviewing your tracker — you don't
                  enter them yourself. {#if signup}Editing your signup sends it back for review.{/if}
                </span>
              </p>

              <div class="su-actions">
                {#if signup}
                  <button
                    type="submit"
                    form="withdraw-form"
                    class="su-withdraw"
                    disabled={withdrawing || submitting}
                  >
                    {withdrawing ? 'Withdrawing...' : 'Withdraw'}
                  </button>
                {/if}
                {#if signedIn}
                  <button type="submit" class="su-submit" disabled={submitting || !canSubmit}>
                    {submitting ? 'Saving...' : signup ? 'Update signup' : 'Submit signup'}
                  </button>
                {:else}
                  <button type="button" class="su-submit" onclick={() => (signInPromptOpen = true)}>
                    Sign in to submit
                  </button>
                {/if}
              </div>
            </footer>
          </form>

          {#if signup}
            <!-- Separate form so the withdraw button posts no signup fields. -->
            <form
              id="withdraw-form"
              method="POST"
              action="?/withdraw"
              {@attach fromAction(enhance, () => () => {
                if (!window.confirm('Withdraw your signup for this season?')) {
                  return async () => {}
                }
                withdrawing = true
                return async ({ update }) => {
                  await update()
                  withdrawing = false
                }
              })}
            ></form>
          {/if}
        {/if}

        {#if ratings}
          <section class="sheet-section su-ratings" id="approved-players">
            <div class="sheet-head">
              <h2 class="sheet-title">
                {ratings.preview ? 'Player ratings preview' : 'Approved players'}
              </h2>
              <span class="su-count">{ratings.rows.length}</span>
              {#if ratings.preview}
                <span class="sheet-note"
                  >{releaseLabel
                    ? `Admins only until ratings are released ${releaseLabel}`
                    : 'Admins only until the first signup is approved'}</span
                >
              {/if}
              <button
                type="button"
                class={['su-preview-toggle', { 'su-toggle-open': listOpen }]}
                aria-expanded={listOpen}
                aria-controls="approved-players-list"
                onclick={() => (listOpen = !listOpen)}
              >
                {listOpen ? 'Hide' : 'Show'}
                <ChevronDown size={14} class="su-toggle-chevron" />
              </button>
            </div>

            {#if listOpen}
              <div class="sheet-body" id="approved-players-list">
                {#if ratings.rows.length === 0}
                  <p class="su-intro">No approved signups yet.</p>
                {:else}
                  <div class="su-search-wrap">
                    <Search size={14} class="su-search-icon" />
                    <input
                      class="su-input su-search"
                      type="search"
                      placeholder="Search Riot ID or Discord"
                      aria-label="Search player ratings"
                      bind:value={ratingsQuery}
                    />
                  </div>
                  <div class="su-table-wrap">
                    <table class="su-table">
                      <thead>
                        <tr>
                          <th class="col-place">#</th>
                          <th>Player</th>
                          <th class="col-discord">Discord</th>
                          <th class="col-score">Rating</th>
                        </tr>
                      </thead>
                      <tbody>
                        {#each ratingRows as row (row.profileId)}
                          <tr>
                            <td class="col-place">{row.place}</td>
                            <td>
                              <a href={resolve(`players/${row.profileId}`)} class="su-player">
                                {row.riotId ?? 'Unknown'}
                              </a>
                            </td>
                            <td class="col-discord">{row.discord ?? '—'}</td>
                            <td class="col-score">
                              {@render ratingCell(row)}
                            </td>
                          </tr>
                        {:else}
                          <tr><td colspan="4" class="su-table-empty">No players match.</td></tr>
                        {/each}
                      </tbody>
                    </table>
                  </div>
                  {#if ratings.rows.some((r) => rowTag(r))}
                    <p class="su-high-key">
                      {#if capPublic}
                        <span class="su-tag su-tag-high">Highlighted</span> tags count toward the
                        {TEAM_MAX_HIGH_TOTAL} Immortal-level limit: an Immortal 2+ peak, a performance
                        score of {HIGH_SCORE_THRESHOLD} or more, or an admin's decision. Every Immortal
                        peak also counts toward the {MAX_IMMORTAL_PLAYERS}-Immortal limit.
                      {:else}
                        <span class="su-tag su-tag-high">Tagged</span> players count toward the Immortal-level
                        limit: they peaked Immortal 2 or higher, perform at Immortal level, or were set
                        to count by an admin.
                      {/if}
                    </p>
                  {/if}
                {/if}
              </div>
            {/if}
          </section>
        {/if}
      {/if}
    </div>
  </div>
</PageContainer>

{#if !signedIn && signInPromptOpen}
  <div
    class="prompt-backdrop"
    role="dialog"
    aria-modal="true"
    aria-labelledby="signin-prompt-title"
    tabindex="-1"
    onclick={(event) => {
      // Only a click on the backdrop itself dismisses — not one that bubbled
      // up from the card.
      if (event.target === event.currentTarget) signInPromptOpen = false
    }}
    onkeydown={(event) => {
      if (event.key === 'Escape') signInPromptOpen = false
    }}
  >
    <div class="prompt-card">
      <button
        type="button"
        class="prompt-close"
        aria-label="Close"
        onclick={() => (signInPromptOpen = false)}
      >
        <X size={16} />
      </button>

      <div class="prompt-icon"><ClipboardList size={22} /></div>
      <h2 class="prompt-title" id="signin-prompt-title">Sign in to sign up</h2>
      <p class="prompt-text">
        {#if signupSeason}
          Registering for {signupSeason.name} needs an account, so admins can reach you about your rank
          and roster. Signing in with Discord creates one.
        {:else}
          Signing up needs an account, so admins can reach you about your rank and roster. Signing
          in with Discord creates one.
        {/if}
      </p>

      <a class="prompt-action" href="/auth/login?returnTo=/signup">
        <DiscordIcon size={16} />
        Continue with Discord
      </a>

      <button type="button" class="prompt-dismiss" onclick={() => (signInPromptOpen = false)}>
        Have a look around first
      </button>
    </div>
  </div>
{/if}

<style src="./page.css"></style>
