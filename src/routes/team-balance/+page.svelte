<script lang="ts">
  import PageContainer from '$lib/components/PageContainer.svelte'
  import { CheckCircle, XCircle, RotateCcw, Search, AlertCircle, Copy, Check } from 'lucide-svelte'
  import { browser } from '$app/environment'
  import { resolve } from '$app/paths'
  import { capTagText, type HighCapReason } from '$lib/team-balance'
  import type { PageProps } from './$types'

  let { data }: PageProps = $props()

  type RatedPlayer = {
    profileId: string
    name: string
    riotId: string | null
    riotIds: string[]
    rank: string | null
    peakRank: string | null
    value: number
    /** Peaked Immortal 1+: limited to `maxImmortals` on the field. */
    immortal: boolean
    /** Why they count toward the high cap: Immortal 2+ peak, performance of the threshold or more, or an admin's call. */
    highReason: HighCapReason | null
    /** Their performance score, sent only along with the caps. */
    performanceScore: number | null
    isManual: boolean
    /** Only admins are sent pending signups. */
    isPending: boolean
  }

  const PENDING_KEY = 'team-balance:include-pending'

  /** Admin-only: let signups still awaiting review into the calculator. Remembered per browser. */
  let includePending = $state(readIncludePending())

  function readIncludePending() {
    if (!browser) return false
    try {
      return localStorage.getItem(PENDING_KEY) === '1'
    } catch {
      return false
    }
  }

  $effect(() => {
    try {
      localStorage.setItem(PENDING_KEY, includePending ? '1' : '0')
    } catch {
      // Storage can be blocked; the toggle still works for this visit.
    }
  })

  const allPlayers = $derived((data.ratedPlayers ?? []) as RatedPlayer[])
  const pendingCount = $derived(allPlayers.filter((p) => p.isPending).length)
  const ratedPlayers = $derived(
    includePending ? allPlayers : allPlayers.filter((p) => !p.isPending)
  )
  const hasRoster = $derived(ratedPlayers.length > 0)
  const season = $derived(data.season)
  /** Null for non-admins until the season is marked active. */
  const cap = $derived(data.cap)
  const minTotal = $derived(cap?.minTotal ?? 0)
  const maxTotal = $derived(cap?.maxTotal ?? 0)
  const maxHighTotal = $derived(cap?.maxHighTotal ?? 0)
  const highThreshold = $derived(cap?.highThreshold ?? 0)
  const maxImmortals = $derived(cap?.maxImmortals ?? 0)
  const isAdmin = $derived(data.user?.role === 'admin')

  const nameKey = (name: string) => name.trim().toLowerCase()

  /**
   * Case-insensitive lookup by display name or any approved Riot ID (with or
   * without the tag). Display names win over Riot IDs where they collide.
   */
  const ratedByName = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- read-only lookup, replaced whole on each recompute
    const map = new Map<string, RatedPlayer>()
    for (const p of ratedPlayers) {
      for (const id of [p.riotId, ...p.riotIds]) {
        if (!id) continue
        const key = nameKey(id)
        if (!map.has(key)) map.set(key, p)
        const bare = key.split('#')[0]
        if (bare && !map.has(bare)) map.set(bare, p)
      }
    }
    for (const p of ratedPlayers) map.set(nameKey(p.name), p)
    return map
  })

  const ROSTER_SIZE = 5
  const blankRoster = () => Array.from({ length: ROSTER_SIZE }, () => '')

  /** Each slot holds just a typed name — the value comes from their signup. */
  let names: string[] = $state(blankRoster())

  function matchedPlayer(name: string): RatedPlayer | null {
    const key = nameKey(name)
    if (!key) return null
    return ratedByName.get(key) ?? null
  }

  /** The slot whose suggestion dropdown is showing, and the option highlighted in it. */
  let openSlot: number | null = $state(null)
  let highlighted = $state(0)

  const MAX_SUGGESTIONS = 8

  /** A row that has text typed but resolves to nobody, once suggestions run out. */
  function isUnknown(index: number) {
    const name = names[index]
    if (name.trim().length === 0 || matchedPlayer(name) !== null) return false
    return openSlot !== index || suggestionsFor(index).length === 0
  }

  const matchedRoster = $derived(
    names
      .map(matchedPlayer)
      .filter((p): p is RatedPlayer => p !== null)
      // The same player typed twice (say by name and by Riot ID) counts once.
      .filter((p, i, all) => all.findIndex((q) => q.profileId === p.profileId) === i)
  )
  const pendingInRoster = $derived(matchedRoster.some((p) => p.isPending))
  const unknownCount = $derived(names.filter((_, i) => isUnknown(i)).length)

  const totalValue = $derived(matchedRoster.reduce((sum, p) => sum + p.value, 0))
  const allFilled = $derived(matchedRoster.length === ROSTER_SIZE)

  // Compared in hundredths, like the stored values, so 100.00 against a 100 cap
  // is not over by float noise.
  const cents = (n: number) => Math.round(n * 100)

  /** Immortal 2+ peaks and strong performers count toward a cap of their own. */
  const isHigh = (p: RatedPlayer) => cap !== null && p.highReason !== null

  /** A rating as the site shows it everywhere: two decimals. */
  const fmt = (n: number) => n.toFixed(2)

  type CapTag = { text: string; title: string; high: boolean }

  /**
   * One short tag for whichever limits a player counts toward: highlighted for
   * the Immortal-level limit, muted for an Immortal 1 peak that only counts
   * toward the most Immortals on the field.
   */
  function capTag(p: RatedPlayer): CapTag | null {
    if (!cap) return null
    const tag = capTagText(p.peakRank, p.highReason)
    if (!tag) return null
    const immortalNote = `counts toward the ${maxImmortals}-Immortal limit`
    let title: string
    if (p.highReason === 'peak') {
      title = `Peaked ${p.peakRank ?? 'Immortal 2 or higher'}: counts toward the ${maxHighTotal} Immortal-level limit and ${immortalNote}`
    } else if (p.highReason === 'performance') {
      const score = p.performanceScore != null ? ` ${fmt(p.performanceScore)}` : ''
      title =
        `Performance score${score} (${highThreshold} or more): counts toward the ${maxHighTotal} Immortal-level limit` +
        (p.immortal ? `. Peaked ${p.peakRank}: ${immortalNote}` : '')
    } else if (p.highReason === 'manual') {
      title =
        `Set by an admin: counts toward the ${maxHighTotal} Immortal-level limit` +
        (p.immortal ? `. Peaked ${p.peakRank}: ${immortalNote}` : '')
    } else {
      title = `Peaked ${p.peakRank}: ${immortalNote} only`
    }
    return { ...tag, title }
  }

  const highPlayers = $derived(matchedRoster.filter(isHigh))
  const highTotal = $derived(highPlayers.reduce((sum, p) => sum + p.value, 0))
  const highOver = $derived(cap !== null && cents(highTotal) > cents(maxHighTotal))
  const immortalCount = $derived(matchedRoster.filter((p) => p.immortal).length)
  const immortalsOver = $derived(cap !== null && immortalCount > maxImmortals)
  const totalOver = $derived(cap !== null && cents(totalValue) > cents(maxTotal))
  // Only a full five can be under the minimum; a partial roster is still being built.
  const totalUnder = $derived(cap !== null && allFilled && cents(totalValue) < cents(minTotal))
  const openSpots = $derived(ROSTER_SIZE - matchedRoster.length)

  /** What is still allowed under a cap, so nobody has to do the subtraction. */
  function roomText(total: number, limit: number, spots: number) {
    const room = cents(limit) - cents(total)
    if (room < 0) return `${fmt(-room / 100)} over`
    const forSpots = spots > 0 ? ` for ${spots} more player${spots === 1 ? '' : 's'}` : ''
    return `${fmt(room / 100)} left${forSpots}`
  }
  const totalRoom = $derived(roomText(totalValue, maxTotal, openSpots))
  // The floor only matters while players are still to be added.
  const totalFloor = $derived(
    openSpots > 0 && cents(minTotal) > cents(totalValue)
      ? `at least ${fmt(minTotal - totalValue)} needed`
      : null
  )
  const highRoom = $derived(roomText(highTotal, maxHighTotal, 0))

  const isEligible = $derived(
    cap !== null && allFilled && !totalOver && !totalUnder && !highOver && !immortalsOver
  )

  /** Each rule the five breaks, with a heading of its own when it is the only one. */
  const problems = $derived.by(() => {
    const list: { heading: string; text: string }[] = []
    if (immortalsOver) {
      list.push({
        heading: 'Too many Immortals.',
        text: `${immortalCount} players peaked Immortal; no more than ${maxImmortals} can play at once.`,
      })
    }
    if (totalOver) {
      list.push({
        heading: 'Over the cap.',
        text: `Total rating ${fmt(totalValue)} is over ${maxTotal} by ${fmt(totalValue - maxTotal)}.`,
      })
    }
    if (totalUnder) {
      list.push({
        heading: 'Under the minimum.',
        text: `Total rating ${fmt(totalValue)} is ${fmt(minTotal - totalValue)} short of the ${minTotal} minimum.`,
      })
    }
    if (highOver) {
      list.push({
        heading: 'Over the Immortal-level limit.',
        text: `Players who count toward it total ${fmt(highTotal)}, over the ${maxHighTotal} limit by ${fmt(highTotal - maxHighTotal)}.`,
      })
    }
    return list
  })

  // ── Copy the lineup as text, for Discord ───────────────────────────────
  let copied = $state(false)
  let copyTimer: ReturnType<typeof setTimeout> | null = null

  function lineupText() {
    const lines = [`${season?.name ?? 'Team'} lineup`]
    matchedRoster.forEach((p, i) => {
      const riot = p.riotId && p.riotId !== p.name ? ` (${p.riotId})` : ''
      const tag = capTag(p)
      lines.push(`${i + 1}. ${p.name}${riot}: ${fmt(p.value)}${tag ? ` · ${tag.text}` : ''}`)
    })
    lines.push('')
    lines.push(
      `Total rating: ${fmt(totalValue)}${cap ? ` (${minTotal}–${maxTotal}, ${totalRoom})` : ''}`
    )
    if (cap) {
      lines.push(`Immortal-level limit: ${fmt(highTotal)} / ${maxHighTotal} (${highRoom})`)
      lines.push(`Immortal peaks: ${immortalCount} / ${maxImmortals}`)
      if (allFilled) {
        lines.push(
          isEligible
            ? 'Eligible'
            : `Not eligible: ${problems.map((p) => p.heading.replace(/\.$/, '').toLowerCase()).join(', ')}`
        )
      }
    }
    return lines.join('\n')
  }

  async function copyLineup() {
    try {
      await navigator.clipboard.writeText(lineupText())
      copied = true
      if (copyTimer) clearTimeout(copyTimer)
      copyTimer = setTimeout(() => (copied = false), 2000)
    } catch {
      window.prompt('Copy your lineup:', lineupText())
    }
  }

  /** Players already picked, so the picker does not offer duplicates. */
  const usedIds = $derived(new Set(matchedRoster.map((p) => p.profileId)))

  function availableFor(index: number) {
    const own = matchedPlayer(names[index])?.profileId
    return ratedPlayers.filter((p) => p.profileId === own || !usedIds.has(p.profileId))
  }

  /** How well a player fits the typed text; lower is better, null is no match. */
  function matchScore(player: RatedPlayer, query: string) {
    const name = nameKey(player.name)
    const ids = [player.riotId, ...player.riotIds].filter((id) => id !== null).map(nameKey)
    if (name.startsWith(query)) return 0
    if (ids.some((id) => id.startsWith(query))) return 1
    if (name.includes(query) || ids.some((id) => id.includes(query))) return 2
    return null
  }

  /** Best matches for what is typed in a slot; the sort keeps same-score players by name. */
  function suggestionsFor(index: number) {
    const query = nameKey(names[index])
    if (!query) return []
    return availableFor(index)
      .map((player) => ({ player, score: matchScore(player, query) }))
      .filter((s): s is { player: RatedPlayer; score: number } => s.score !== null)
      .sort((a, b) => a.score - b.score)
      .slice(0, MAX_SUGGESTIONS)
      .map((s) => s.player)
  }

  function handleInput(index: number) {
    openSlot = index
    highlighted = 0
  }

  function pick(index: number, player: RatedPlayer) {
    // Two players can share a display name, so fall back to the Riot ID to keep the pick exact.
    names[index] =
      ratedByName.get(nameKey(player.name)) === player
        ? player.name
        : (player.riotId ?? player.name)
    openSlot = null
  }

  function handleKeydown(e: KeyboardEvent, index: number) {
    const suggestions = suggestionsFor(index)
    if (e.key === 'Escape') {
      openSlot = null
    } else if (suggestions.length === 0) {
      return
    } else if (openSlot !== index) {
      if (e.key === 'ArrowDown') handleInput(index)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      highlighted = (highlighted + 1) % suggestions.length
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      highlighted = (highlighted - 1 + suggestions.length) % suggestions.length
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(index, suggestions[highlighted])
    }
  }

  function clearAll() {
    names = blankRoster()
  }
</script>

<svelte:head><title>Team Balance Calculator</title></svelte:head>

<PageContainer>
  <div class="page-content-narrow py-6">
    <div class="sheet tb-sheet">
      <header class="tb-head">
        <h1 class="tb-title">Team Balance</h1>
        <p class="tb-sub">
          {season
            ? `Add five players approved for ${season.name} to check their combined rating against the cap.`
            : 'Add five registered players to check their combined rating against the cap.'}
        </p>
      </header>

      {#if !cap}
        <div class="tb-notice">
          <AlertCircle size={15} class="tb-notice-icon" />
          <p>
            <strong>Cap not announced yet.</strong>
            The team cap will be shown here once the season starts. You can still build a roster and see
            its total.
          </p>
        </div>
      {/if}

      {#if isAdmin && includePending && pendingInRoster}
        <div class="tb-notice">
          <AlertCircle size={15} class="tb-notice-icon" />
          <p>
            <strong>Pending players in this roster.</strong>
            Their values may change on review, and players can't select them until they're approved.
          </p>
        </div>
      {/if}

      {#if !hasRoster}
        <div class="tb-notice">
          <AlertCircle size={15} class="tb-notice-icon" />
          <p>
            <strong>No rated players yet.</strong>
            Values come from approved signups. Once an admin approves players for
            {season ? season.name : 'the season taking signups'}, they'll be selectable here.
          </p>
        </div>
      {/if}

      <!-- Cap summary -->
      <section class="tb-summary" aria-label="Roster summary">
        <div class="tb-stats">
          <div class="tb-stat">
            <span class="tb-stat-label">Total rating</span>
            <span
              class="tb-stat-value"
              class:tb-over={totalOver || totalUnder}
              class:tb-ok={isEligible}
            >
              {matchedRoster.length > 0 ? fmt(totalValue) : '—'}{cap ? ` / ${maxTotal}` : ''}
            </span>
            {#if cap}
              <span class="tb-stat-room" class:tb-over={totalOver}>
                {totalRoom}{totalFloor ? ` · ${totalFloor}` : ''}
              </span>
            {/if}
          </div>
          {#if cap}
            <div class="tb-stat">
              <span
                class="tb-stat-label"
                title="Players who peaked Immortal 2 or higher, have a performance score of {highThreshold} or more, or were set to count by an admin"
                >Immortal-level limit</span
              >
              <span class="tb-stat-value" class:tb-over={highOver} class:tb-muted={!highOver}>
                {fmt(highTotal)} / {maxHighTotal}
              </span>
              <span class="tb-stat-room" class:tb-over={highOver}>{highRoom}</span>
            </div>
            <div class="tb-stat">
              <span class="tb-stat-label">Immortal peaks</span>
              <span
                class="tb-stat-value"
                class:tb-over={immortalsOver}
                class:tb-muted={!immortalsOver}
              >
                {immortalCount} / {maxImmortals}
              </span>
            </div>
          {/if}
          <div class="tb-stat">
            <span class="tb-stat-label">Players</span>
            <span class="tb-stat-value tb-muted">{matchedRoster.length}/{ROSTER_SIZE}</span>
          </div>
        </div>

        <!-- A full five gets a verdict; a partial one only once it already breaks a rule. -->
        {#if cap && (allFilled || problems.length > 0)}
          <div
            class="tb-verdict"
            class:tb-verdict-ok={isEligible}
            class:tb-verdict-bad={!isEligible}
          >
            {#if isEligible}
              <CheckCircle size={16} />
              <span>
                <strong>Eligible.</strong> Total rating {fmt(totalValue)} is within the
                {minTotal}–{maxTotal} range, and every other limit is met.
              </span>
            {:else}
              <XCircle size={16} />
              <span>
                <strong>{problems.length === 1 ? problems[0]!.heading : 'Not eligible.'}</strong>
                {problems.map((p) => p.text).join(' ')}
              </span>
            {/if}
          </div>
        {/if}
      </section>

      <!-- Roster -->
      <section class="sheet-section">
        <div class="sheet-head">
          <h2 class="sheet-title">Roster</h2>
          {#if unknownCount > 0}
            <span class="tb-warn">
              <AlertCircle size={12} />
              {unknownCount}
              {unknownCount === 1 ? 'name is' : 'names are'} not a registered player
            </span>
          {/if}
        </div>

        <div class="sheet-body">
          <div class="tb-rows">
            {#each names as name, i (i)}
              {@const matched = matchedPlayer(name)}
              {@const unknown = isUnknown(i)}
              {@const suggestions = openSlot === i ? suggestionsFor(i) : []}
              <div class="tb-row" class:tb-row-matched={matched} class:tb-row-unknown={unknown}>
                <span class="tb-row-num">{i + 1}</span>

                <div class="tb-row-name">
                  <input
                    type="text"
                    id="player-{i}"
                    role="combobox"
                    aria-label="Player {i + 1}"
                    aria-autocomplete="list"
                    aria-expanded={suggestions.length > 0}
                    aria-controls="player-options-{i}"
                    aria-activedescendant={suggestions.length > 0
                      ? `player-option-${i}-${highlighted}`
                      : undefined}
                    autocomplete="off"
                    bind:value={names[i]}
                    oninput={() => handleInput(i)}
                    onkeydown={(e) => handleKeydown(e, i)}
                    onblur={() => (openSlot = null)}
                    placeholder={hasRoster ? 'Search by name or Riot ID' : 'No players available'}
                    disabled={!hasRoster}
                    class="tb-input"
                  />

                  {#if suggestions.length > 0}
                    <div class="tb-suggestions" id="player-options-{i}" role="listbox">
                      {#each suggestions as player, s (player.profileId)}
                        {@const tag = capTag(player)}
                        <button
                          type="button"
                          id="player-option-{i}-{s}"
                          class="tb-suggestion"
                          class:tb-suggestion-active={s === highlighted}
                          role="option"
                          aria-selected={s === highlighted}
                          tabindex="-1"
                          onmousedown={(e) => e.preventDefault()}
                          onmouseenter={() => (highlighted = s)}
                          onclick={() => pick(i, player)}
                        >
                          <span class="tb-suggestion-text">
                            <span class="tb-suggestion-name"
                              >{player.name}
                              {#if player.isPending}<span class="tb-pending-tag">pending</span
                                >{/if}</span
                            >
                            {#if player.riotId && player.riotId !== player.name}
                              <span class="tb-suggestion-riot">{player.riotId}</span>
                            {/if}
                          </span>
                          <span class="tb-suggestion-value"
                            >{#if tag}<span
                                class="tb-high-tag"
                                class:tb-tag-muted={!tag.high}
                                title={tag.title}>{tag.text}</span
                              >{/if}{fmt(player.value)}</span
                          >
                        </button>
                      {/each}
                    </div>
                  {/if}

                  {#if !name}
                    <span class="tb-row-icon"><Search size={13} /></span>
                  {:else if unknown}
                    <span class="tb-row-icon tb-row-icon-warn"><AlertCircle size={14} /></span>
                  {/if}
                </div>

                <div class="tb-row-value">
                  {#if matched}
                    {@const tag = capTag(matched)}
                    <span class="tb-value-num">{fmt(matched.value)}</span>
                    {#if tag}
                      <span
                        class="tb-value-src"
                        class:tb-imm-src={tag.high}
                        class:tb-imm-muted={!tag.high}
                        title={tag.title}>{tag.text}</span
                      >
                    {/if}
                    {#if matched.isPending}
                      <span class="tb-value-src tb-pending-src">pending</span>
                    {:else if matched.isManual}
                      <span class="tb-value-src">set by admin</span>
                    {:else if matched.rank}
                      <span class="tb-value-src">{matched.rank}</span>
                    {/if}
                  {:else if unknown}
                    <span class="tb-value-unknown">not found</span>
                  {:else}
                    <span class="tb-value-empty">—</span>
                  {/if}
                </div>

                <button
                  type="button"
                  class="tb-row-clear"
                  aria-label="Clear slot {i + 1}"
                  disabled={!name}
                  onclick={() => (names[i] = '')}
                >
                  <XCircle size={14} />
                </button>
              </div>
            {/each}
          </div>
        </div>
      </section>

      <footer class="tb-foot">
        <div class="tb-foot-note">
          <p>
            Each player's <strong>rating</strong> is 75% rank score (current and peak rank) and 25%
            performance score (how they played against the whole league in past seasons), plus any
            admin adjustment. {#if cap}A starting five's ratings must total {minTotal}–{maxTotal}.
              Players who peaked Immortal 2 or higher, have a performance score of {highThreshold}
              or more, or were set to count by an admin also count toward a
              {maxHighTotal} Immortal-level limit (highlighted tags; an admin can also exempt a player),
              and at most {maxImmortals} players who peaked Immortal 1 or higher can play at once (any
              peak tag).{/if}
            Every five on the field must be legal, including after a sub comes in.
          </p>
          <p>
            <a href={resolve('/signup') + '#approved-players'} class="tb-foot-link"
              >See every approved player's rating</a
            >
          </p>
        </div>
        <div class="tb-foot-actions">
          <button
            type="button"
            class="tb-btn"
            onclick={copyLineup}
            disabled={matchedRoster.length === 0}
            title="Copy the lineup as text, ready to paste in Discord"
          >
            {#if copied}<Check size={13} /> Copied{:else}<Copy size={13} /> Copy lineup{/if}
          </button>
          <button type="button" class="tb-btn" onclick={clearAll}>
            <RotateCcw size={13} /> Clear all
          </button>
        </div>
      </footer>

      {#if isAdmin}
        <section class="sheet-section tb-admin">
          <div class="sheet-head">
            <h2 class="sheet-title">Admin</h2>
            <span class="sheet-note">Only you see this</span>
          </div>
          <div class="sheet-body tb-admin-body">
            <label class="tb-toggle">
              <input type="checkbox" bind:checked={includePending} />
              <span>
                Include pending players
                <span class="tb-toggle-note">
                  {pendingCount}
                  {pendingCount === 1 ? 'signup awaits' : 'signups await'} review · only you see this
                </span>
              </span>
            </label>
          </div>
        </section>
      {/if}
    </div>
  </div>
</PageContainer>

<style src="./page.css"></style>
