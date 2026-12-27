<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import { goto } from '$app/navigation'
  import type { PageProps } from './$types'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import EmptyState from '#lib/components/EmptyState.svelte'
  import { Search } from '@lucide/svelte'
  import { SvelteURLSearchParams } from 'svelte/reactivity'
  import { resolve } from '$app/paths'
  import { agentIconUrl, rankIconUrlByKey } from '#lib/icons.ts'
  import { statsRowKey, displayPlayerName } from '#lib/stats/ui.ts'
  import { resolveBatchSection } from '#lib/stats/sections.ts'
  import BatchPicker from '#lib/components/stats/BatchPicker.svelte'
  import ExternalEventsToggle from '#lib/components/ExternalEventsToggle.svelte'
  import { externalEvents } from '#lib/stores/external-events.svelte.ts'
  import ColumnsMenu from '#lib/components/stats/ColumnsMenu.svelte'
  import { parseRank, rankLabel, rankValue, rankBaseValue, rankImageKey } from '#lib/ranks/ranks.ts'
  import type { ScatterPoint } from '#lib/components/stats/AcsKastScatter.svelte'

  let { data }: PageProps = $props()

  const batchId = $derived(data.batchId as string | null)
  const batch = $derived(data.batch)
  const batches = $derived(data.batches ?? [])

  /**
   * Win rates are not stored — they are a ratio of columns that are. Deriving
   * them here keeps them sortable and filterable like any other stat.
   * `rounds` can be null on older imports, so fall back to won + lost.
   */
  function ratePct(won: unknown, total: unknown, ...fallbackParts: unknown[]): number | null {
    const w = Number(won)
    if (!Number.isFinite(w)) return null

    let t = Number(total)
    if (!Number.isFinite(t) || t <= 0) {
      t = fallbackParts.reduce<number>((sum, part) => {
        const v = Number(part)
        return sum + (Number.isFinite(v) ? v : 0)
      }, 0)
    }
    if (!Number.isFinite(t) || t <= 0) return null

    return (w / t) * 100
  }

  /** External events (Shitter League) get their own rating column. */
  const isExternal = $derived(Boolean(data.isExternal))

  /**
   * SLR = 0.898·KPR + 0.228·APR − 0.434·DPR + 0.5·KAST + 0.0005·ACS
   *     + 0.0005·ADR + 0.005·FKPG + 0.175, rounded to 3 dp.
   * KAST is stored as a percentage (72.5), so it is scaled to a fraction first.
   * Any missing input yields null rather than a misleadingly low rating.
   */
  function slr(row: Record<string, unknown>): number | null {
    const inputs = [row.kpr, row.apr, row.dpr, row.kast_pct, row.acs, row.adr, row.fkpg]
    if (inputs.some((v) => v === null || v === undefined || v === '')) return null
    const [kpr, apr, dpr, kastPct, acs, adr, fkpg] = inputs.map(Number)
    if (![kpr, apr, dpr, kastPct, acs, adr, fkpg].every(Number.isFinite)) return null
    const value =
      0.898 * kpr +
      0.228 * apr -
      0.434 * dpr +
      0.5 * (kastPct / 100) +
      0.0005 * acs +
      0.0005 * adr +
      0.005 * fkpg +
      0.175
    return Math.round(value * 1000) / 1000
  }

  const rows = $derived(
    (data.rows ?? []).map(
      (row) =>
        ({
          ...row,
          win_pct: ratePct(row.games_won, row.games, row.games_won, row.games_lost),
          round_win_pct: ratePct(row.rounds_won, row.rounds, row.rounds_won, row.rounds_lost),
          clutch_win_pct: ratePct(row.clutches_won, row.clutches_attempted),
          slr: isExternal ? slr(row) : null,
          agentList: parseAgents(row.agents),
        }) as typeof row & {
          win_pct: number | null
          round_win_pct: number | null
          clutch_win_pct: number | null
          slr: number | null
          agentList: string[]
        }
    )
  )
  const viewer = $derived(
    (data.viewer ?? null) as {
      profileId: string
      riotNames: string[]
    } | null
  )

  /** The viewer's own row: claimed by their profile, or imported under one of their Riot names. */
  function isViewerRow(r: Record<string, unknown>): boolean {
    if (!viewer) return false
    if (r.profile_id) return r.profile_id === viewer.profileId
    const name = String(r.player_name ?? '')
      .trim()
      .toLowerCase()
    return name !== '' && viewer.riotNames.includes(name)
  }

  const initialQ = $derived(String(data.initialQ ?? ''))
  /** The minimum the link asked for; null means use `defaultMinGames`. */
  const initialMinGames = $derived(
    data.initialMinGames == null ? null : Number(data.initialMinGames) || 0
  )
  const initialSort = $derived(String(data.initialSort ?? 'acs'))
  const initialDir = $derived((data.initialDir ?? 'desc') as 'asc' | 'desc')
  const initialRankSort = $derived(Boolean(data.initialRankSort))
  const initialDisregardTier = $derived(Boolean(data.initialDisregardTier))

  // Seeded from the URL so the server-rendered markup already reflects the
  // active toggles; the effect below keeps them in step on later navigations.
  const seed = untrack(() => ({
    rankSort: Boolean(data.initialRankSort),
    disregardTier: Boolean(data.initialDisregardTier),
    chartOpen: Boolean(data.initialChart),
  }))

  let sortKey = $state<string>('acs')
  let sortDir = $state<'asc' | 'desc'>('desc')
  let rankSort = $state(seed.rankSort)
  let disregardTier = $state(seed.disregardTier)
  /** The ACS vs KAST chart under the table; closed unless asked for. */
  let chartOpen = $state(seed.chartOpen)

  let selectedBatchId = $state<string | null>(null)
  let search = $state('')
  let minGames = $state<number>(0)
  let findMeError = $state<string | null>(null)
  let highlightMe = $state(false)

  $effect(() => {
    search = initialQ
    minGames = Math.max(0, Math.trunc(initialMinGames ?? defaultMinGames))
    sortKey = initialSort
    sortDir = initialDir
    rankSort = initialRankSort
    disregardTier = initialDisregardTier
  })

  $effect(() => {
    selectedBatchId = batchId
    findMeError = null
    highlightMe = false
  })

  let urlSyncTimer: number | null = null

  /** A sync left over from this table must not rewrite the next page's URL. */
  function cancelUrlSync() {
    if (urlSyncTimer !== null) window.clearTimeout(urlSyncTimer)
    urlSyncTimer = null
  }
  onDestroy(cancelUrlSync)

  function syncUrlNow() {
    if (typeof window === 'undefined') return
    const u = new URL(window.location.href)
    const params = u.searchParams

    const q = search.trim()
    if (q) params.set('q', q)
    else params.delete('q')

    const mg = Math.max(0, Math.trunc(minGames))
    if (mg !== defaultMinGames) params.set('minGames', String(mg))
    else params.delete('minGames')

    if (sortKey) params.set('sort', sortKey)
    else params.delete('sort')

    if (sortDir) params.set('dir', sortDir)
    else params.delete('dir')

    // Toggles survive changing batch and reloading.

    if (rankSort) params.set('rankSort', '1')
    else params.delete('rankSort')

    if (disregardTier) params.set('ignoreTier', '1')
    else params.delete('ignoreTier')

    params.delete('view')
    if (chartOpen) params.set('chart', '1')
    else params.delete('chart')

    const next = u.pathname + (params.toString() ? `?${params.toString()}` : '')
    const current = window.location.pathname + window.location.search
    if (next !== current) {
      // Keep SvelteKit's own entry state, or the back button stops loading this page.
      window.history.replaceState(window.history.state, '', next)
    }
  }

  function scheduleUrlSync(delayMs = 200) {
    if (typeof window === 'undefined') return
    if (urlSyncTimer !== null) window.clearTimeout(urlSyncTimer)
    urlSyncTimer = window.setTimeout(() => {
      urlSyncTimer = null
      syncUrlNow()
    }, delayMs)
  }

  $effect(() => {
    // Keep URL in sync for shareable filter state.
    // Sort updates are handled immediately inside toggleSort.
    void search
    void minGames
    void rankSort
    void disregardTier
    void chartOpen
    scheduleUrlSync(200)
  })

  function qp(next: { batchId?: string | null }) {
    const params = new SvelteURLSearchParams()
    const nextBatch = next.batchId === undefined ? batchId : next.batchId
    if (nextBatch) params.set('batchId', nextBatch)
    const q = search.trim()
    if (q) params.set('q', q)
    // The default differs by table, so only a minimum the visitor chose carries over.
    const mg = Math.max(0, Math.trunc(minGames))
    if (mg !== defaultMinGames) params.set('minGames', String(mg))
    if (sortKey) params.set('sort', sortKey)
    if (sortDir) params.set('dir', sortDir)
    if (rankSort) params.set('rankSort', '1')
    if (disregardTier) params.set('ignoreTier', '1')
    if (chartOpen) params.set('chart', '1')

    const qs = params.toString()
    return qs ? `/stats?${qs}` : '/stats'
  }

  function unclaimedHref(playerName: string) {
    const params = new SvelteURLSearchParams()
    params.set('name', playerName)
    if (selectedBatchId) params.set('batchId', selectedBatchId)
    const qs = params.toString()
    return `${resolve('/players/unclaimed')}?${qs}`
  }

  function fmt(n: unknown, digits = 1) {
    if (n === null || n === undefined || n === '') return '—'
    const v = Number(n)
    if (!Number.isFinite(v)) return '—'
    return v.toFixed(digits)
  }

  function rankIconUrl(leagueRank: unknown): string | null {
    if (typeof leagueRank !== 'string') return null
    return rankIconUrlByKey(rankImageKey(leagueRank))
  }

  const hasAnyRanks = $derived(rows.some((r: Record<string, unknown>) => !!r.league_rank))

  function parseAgents(value: unknown): string[] {
    if (typeof value !== 'string') return []
    const tokens = value
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
    return Array.from(new Set(tokens))
  }

  const baseColumns = [
    { key: 'agents', label: 'Agents', digits: 0 },
    { key: 'games', label: 'Games', digits: 0 },
    { key: 'games_won', label: 'W', digits: 0 },
    { key: 'games_lost', label: 'L', digits: 0 },
    { key: 'win_pct', label: 'Win%', digits: 1 },
    { key: 'rounds', label: 'Rounds', digits: 0 },
    { key: 'rounds_won', label: 'RW', digits: 0 },
    { key: 'rounds_lost', label: 'RL', digits: 0 },
    { key: 'round_win_pct', label: 'RWin%', digits: 1 },
    { key: 'acs', label: 'ACS', digits: 0 },
    { key: 'kd', label: 'K/D', digits: 2 },
    { key: 'kast_pct', label: 'KAST%', digits: 1 },
    { key: 'adr', label: 'ADR', digits: 0 },
    { key: 'kills', label: 'K', digits: 0 },
    { key: 'deaths', label: 'D', digits: 0 },
    { key: 'assists', label: 'A', digits: 0 },
    { key: 'kpg', label: 'KPG', digits: 1 },
    { key: 'kpr', label: 'KPR', digits: 2 },
    { key: 'dpg', label: 'DPG', digits: 1 },
    { key: 'dpr', label: 'DPR', digits: 2 },
    { key: 'apg', label: 'APG', digits: 1 },
    { key: 'apr', label: 'APR', digits: 2 },
    { key: 'fk', label: 'FK', digits: 0 },
    { key: 'fd', label: 'FD', digits: 0 },
    { key: 'fkpg', label: 'FKPG', digits: 1 },
    { key: 'fdpg', label: 'FDPG', digits: 1 },
    { key: 'hs_pct', label: 'HS%', digits: 1 },
    { key: 'plants', label: 'Plants', digits: 0 },
    { key: 'plants_per_game', label: 'Plants/G', digits: 2 },
    { key: 'defuses', label: 'Defuses', digits: 0 },
    { key: 'defuses_per_game', label: 'Defuses/G', digits: 2 },
    // Only batches generated from Riot-imported matches carry these; every
    // CSV batch shows a dash, which is why they are off by default.
    { key: 'mk_2k', label: '2K', digits: 0 },
    { key: 'mk_3k', label: '3K', digits: 0 },
    { key: 'mk_4k', label: '4K', digits: 0 },
    { key: 'mk_5k', label: '5K', digits: 0 },
    { key: 'mk_6k', label: '6K', digits: 0 },
    { key: 'mk_7k', label: '7K', digits: 0 },
    { key: 'clutches_won', label: 'Clutch W', digits: 0 },
    { key: 'clutches_attempted', label: 'Clutch A', digits: 0 },
    { key: 'clutch_win_pct', label: 'Clutch%', digits: 1 },
  ]

  // SLR sits just before ACS, and only exists for external events.
  const allColumns = $derived.by(() => {
    if (!isExternal) return baseColumns
    const at = baseColumns.findIndex((c) => c.key === 'acs')
    return [
      ...baseColumns.slice(0, at),
      { key: 'slr', label: 'SLR', digits: 3 },
      ...baseColumns.slice(at),
    ]
  })

  // `slr` is harmless on rivals batches — it has no column there to show.
  const defaultVisible = [
    'slr',
    'agents',
    'games',
    'win_pct',
    'round_win_pct',
    'acs',
    'kd',
    'adr',
    'kast_pct',
    'hs_pct',
  ]
  let visibleColumns = $state<string[]>([...defaultVisible])
  /**
   * How well someone played comes first and what it was based on comes last, so
   * the column the table ranks by is on screen on a phone.
   */
  const LEADING_COLUMNS = ['slr', 'acs', 'kd', 'adr', 'kast_pct', 'hs_pct']
  const TRAILING_COLUMNS = ['games', 'win_pct', 'round_win_pct', 'agents']
  function columnRank(key: string) {
    if (LEADING_COLUMNS.includes(key)) return LEADING_COLUMNS.indexOf(key)
    const trailing = TRAILING_COLUMNS.indexOf(key)
    return LEADING_COLUMNS.length + 1 + trailing
  }
  const shownColumns = $derived(
    allColumns
      .filter((c) => visibleColumns.includes(c.key))
      .sort((a, b) => columnRank(a.key) - columnRank(b.key))
  )
  /** Phones only: min games and columns sit behind one button. */
  let filtersOpen = $state(false)

  /** Agent icons shown per row before the rest fold into "+N". */
  const MAX_AGENT_ICONS = 4

  /** A claimed player's profile name wins over the Riot name the stats were imported under. */
  function rowName(r: Record<string, unknown>): string {
    return displayPlayerName(r?.profile_name ?? r?.player_name)
  }

  type Row = (typeof rows)[number]

  function compareValues(a: Row, b: Row, key: string) {
    if (key === 'player_name') {
      return rowName(a).localeCompare(rowName(b), undefined, { sensitivity: 'base' })
    }
    if (key === 'agents') {
      return a.agentList.length - b.agentList.length
    }
    const av = (a as Record<string, unknown>)[key]
    const bv = (b as Record<string, unknown>)[key]
    const an = Number(av)
    const bn = Number(bv)
    const aNumOk = Number.isFinite(an)
    const bNumOk = Number.isFinite(bn)
    if (aNumOk && bNumOk) return an - bn
    return String(av ?? '').localeCompare(String(bv ?? ''), undefined, { sensitivity: 'base' })
  }

  function toggleSort(nextKey: string) {
    if (sortKey === nextKey) {
      sortDir = sortDir === 'desc' ? 'asc' : 'desc'
      syncUrlNow()
      return
    }

    sortKey = nextKey
    sortDir = nextKey === 'player_name' ? 'asc' : 'desc'
    syncUrlNow()
  }

  const maxGames = $derived.by(() => {
    let max = 0
    for (const r of rows) {
      const g = Number(r?.games ?? 0)
      if (Number.isFinite(g)) max = Math.max(max, Math.trunc(g))
    }
    return max
  })

  /**
   * Out of the box the table hides players with only a handful of games, whose
   * one good map would top every column: a fifth of the most games anyone
   * played in this table, between 1 and 10. Tiny tables show everyone.
   */
  const defaultMinGames = $derived(
    maxGames < 5 ? 0 : Math.min(10, Math.max(1, Math.round(maxGames / 5)))
  )

  $effect(() => {
    if (minGames > maxGames) minGames = maxGames
  })

  const filteredRows = $derived.by(() => {
    const q = search.trim().toLowerCase()
    const mg = Math.max(0, Math.trunc(minGames))

    return rows.filter((r: Record<string, unknown>) => {
      const nameOk = !q
        ? true
        : rowName(r).toLowerCase().includes(q) ||
          String(r.player_name ?? '')
            .toLowerCase()
            .includes(q)

      if (!nameOk) return false
      if (mg <= 0) return true
      return Number(r?.games ?? 0) >= mg
    })
  })

  const sortedRows = $derived.by(() => {
    const key = sortKey
    const dir = sortDir
    const copy = [...filteredRows]
    copy.sort((a, b) => {
      if (rankSort) {
        const valueFn = disregardTier ? rankBaseValue : rankValue
        const aRank = valueFn(a.league_rank as string)
        const bRank = valueFn(b.league_rank as string)
        if (aRank !== bRank) return bRank - aRank
      }
      const delta = compareValues(a, b, key)
      if (delta !== 0) return dir === 'asc' ? delta : -delta
      return 0
    })
    return copy
  })

  /** Find me also marks the viewer's dot on the chart, until the chart closes. */
  let graphFound = $state(false)

  $effect(() => {
    if (!chartOpen) graphFound = false
  })

  async function findMe() {
    if (!viewer?.profileId) return
    findMeError = null

    // Ensure row isn't filtered out.
    search = ''
    minGames = 0
    syncUrlNow()
    highlightMe = false
    await tick()

    const el = document.querySelector('[data-viewer-row]')
    if (!el) {
      findMeError = 'Could not find you in this batch.'
      return
    }

    graphFound = showGraphs && scatterPoints.some((p) => p.isViewer)
    highlightMe = true
    // The table scrolls in its own box; keep the page itself where it is.
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    window.setTimeout(() => (highlightMe = false), 2000)
  }

  /** Batch name and the visible player count. */
  const batchSubtitle = $derived.by(() => {
    const parts: string[] = []
    if (batch?.display_name) {
      parts.push(String(batch.display_name))
    } else if (batchId) {
      parts.push(String(batchId))
    } else {
      parts.push('No imports yet')
    }
    parts.push(
      sortedRows.length === rows.length
        ? `${rows.length} players`
        : `${sortedRows.length} of ${rows.length} players`
    )
    return parts.join(' · ')
  })

  const sortedLabel = $derived(
    sortKey === 'player_name'
      ? 'Player'
      : (allColumns.find((c) => c.key === sortKey)?.label ?? sortKey)
  )

  const footCount = $derived(
    `${sortedRows.length} of ${rows.length} players` +
      (minGames > 0 ? ` · ${Math.trunc(minGames)}+ games` : '')
  )

  const sortNote = $derived(
    (rankSort ? `By rank${disregardTier ? ' (ignoring tier)' : ''}, then sorted` : 'Sorted') +
      ` by ${sortedLabel}, ${sortDir === 'desc' ? 'high to low' : 'low to high'}`
  )

  const allEvents = $derived((data.events ?? []) as Array<{ name: string; external: boolean }>)
  const hasExternalEvents = $derived(allEvents.some((e) => e.external))
  // External events stay out of the picker unless shown — except the one being
  // viewed (a link or the remembered table), which must stay selectable.
  const events = $derived.by(() => {
    if (externalEvents.show) return allEvents
    const viewing = batches.find((b) => b.id === batchId)?.event
    return allEvents.filter((e) => !e.external || e.name === viewing)
  })

  /**
   * The chart only exists for a season's Full Season tab. `chartOpen` stays as
   * picked so moving between seasons keeps it open; other phases hide the
   * section entirely.
   */
  const isFullSeason = $derived.by(() => {
    const current = batches.find((b) => b.id === batchId)
    return current ? resolveBatchSection(current) === 'full' : false
  })
  const showGraphs = $derived(isFullSeason && chartOpen)

  const scatterPoints = $derived.by((): ScatterPoint[] => {
    if (!showGraphs) return []
    return filteredRows.flatMap((r: Record<string, unknown>, index: number) => {
      // Number(null) is 0, which would plot missing stats at the origin.
      if (r.acs == null || r.kast_pct == null) return []
      const acs = Number(r.acs)
      const kast = Number(r.kast_pct)
      if (!Number.isFinite(acs) || !Number.isFinite(kast)) return []
      // A KAST of 0 means the import had no KAST, not a real score (Season 2's
      // one-game "Red/firebug" row). Plotted, it drags the axis down to 0%.
      if (kast <= 0) return []
      return [
        {
          key: statsRowKey(r, index),
          name: rowName(r),
          acs,
          kast,
          isViewer: isViewerRow(r),
          rankLabel: rankLabel(r.league_rank as string | null),
          rankTier: parseRank(r.league_rank as string | null)?.name ?? null,
        },
      ]
    })
  })

  const foundPointKey = $derived(
    graphFound ? (scatterPoints.find((p) => p.isViewer)?.key ?? null) : null
  )

  let changingBatch = $state(false)

  async function goToBatch(id: string) {
    cancelUrlSync()
    changingBatch = true
    try {
      // qp() returns a site path with a query string
      await goto(qp({ batchId: id }))
    } finally {
      changingBatch = false
    }
  }
</script>

<svelte:head><title>Player Stats</title></svelte:head>

<PageContainer>
  <div class="stats-page">
    <header class="stats-head">
      <div>
        <h1 class="stats-title">Player Stats</h1>
        <p class="stats-sub">{batchSubtitle}</p>
      </div>
      {#if viewer?.profileId}
        <button type="button" class="tool-btn" onclick={findMe}>Find me</button>
      {/if}
    </header>

    <div class="sheet">
      <!-- One control bar: which table, then filters, then what to show. -->
      <div class="toolbar">
        <BatchPicker {batches} {events} {batchId} onPick={goToBatch} />

        <div class="search-wrap">
          <span class="search-icon"><Search size={14} /></span>
          <input
            class="search-input"
            placeholder="Search players"
            aria-label="Search players"
            bind:value={search}
          />
        </div>

        <button
          type="button"
          class="tool-btn filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls="stats-filters"
          onclick={() => (filtersOpen = !filtersOpen)}
        >
          Filters{minGames > 0 ? ` · ${minGames}+ games` : ''}
        </button>

        <div class="filters" class:filters-open={filtersOpen} id="stats-filters">
          <div class="min-games">
            <label class="min-games-label" for="stats-min-games">Min games</label>
            <input
              id="stats-min-games"
              type="range"
              min="0"
              max={maxGames}
              step="1"
              value={String(minGames)}
              disabled={maxGames <= 0}
              class="min-games-range"
              oninput={(e) => {
                minGames = Number((e.currentTarget as HTMLInputElement).value)
              }}
            />
            <input
              type="number"
              inputmode="numeric"
              min="0"
              max={maxGames}
              step="1"
              value={String(Math.max(0, Math.trunc(minGames)))}
              disabled={maxGames <= 0}
              class="min-games-value"
              aria-label="Min games"
              oninput={(e) => {
                const el = e.currentTarget as HTMLInputElement
                if (el.value === '') return
                const n = Math.trunc(Number(el.value))
                if (!Number.isFinite(n)) return
                const clamped = Math.min(Math.max(0, n), maxGames)
                minGames = clamped
                if (clamped !== n) el.value = String(clamped)
              }}
              onblur={(e) => {
                ;(e.currentTarget as HTMLInputElement).value = String(
                  Math.max(0, Math.trunc(minGames))
                )
              }}
              onkeydown={(e) => {
                if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
              }}
            />
          </div>

          <div class="toolbar-end">
            {#if hasExternalEvents}
              <ExternalEventsToggle label="External events" />
            {/if}
            <ColumnsMenu
              columns={allColumns}
              bind:visible={visibleColumns}
              defaults={defaultVisible}
              showRankSort={hasAnyRanks}
              bind:rankSort
              bind:disregardTier
            />
          </div>
        </div>
      </div>

      {#if findMeError}
        <div class="alert">{findMeError}</div>
      {/if}

      {#if sortedRows.length === 0}
        <div class="empty-wrap">
          <EmptyState
            size="sm"
            title="No players match these filters"
            text="Try another season, rank or search."
          />
        </div>
      {:else}
        <div class={['stats-table-wrap', { loading: changingBatch }]} aria-busy={changingBatch}>
          <table class="stats-table">
            <thead>
              <tr>
                <th class="col-index">#</th>
                {#if hasAnyRanks}
                  <th class="col-rank">Rank</th>
                {/if}
                <th class={['col-player', { sorted: sortKey === 'player_name' }]}>
                  <button
                    type="button"
                    class="sort-btn"
                    onclick={() => toggleSort('player_name')}
                    title="Sort by player"
                  >
                    Player
                    <span class="sort-caret">
                      {sortKey === 'player_name' ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                    </span>
                  </button>
                </th>
                {#each shownColumns as col (col.key)}
                  <th
                    class={[
                      'col-stat',
                      { 'col-agents': col.key === 'agents', sorted: sortKey === col.key },
                    ]}
                    aria-sort={sortKey === col.key
                      ? sortDir === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : undefined}
                  >
                    <button
                      type="button"
                      class="sort-btn"
                      onclick={() => toggleSort(col.key)}
                      title={`Sort by ${col.label}`}
                    >
                      {col.label}
                      <span class="sort-caret">
                        {sortKey === col.key ? (sortDir === 'asc' ? '▲' : '▼') : ''}
                      </span>
                    </button>
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each sortedRows as row, index (statsRowKey(row, index))}
                <tr
                  id={row.profile_id ? `profile-${row.profile_id}` : undefined}
                  data-viewer-row={isViewerRow(row) || undefined}
                  class={{ 'row-highlight': highlightMe && isViewerRow(row) }}
                >
                  <td class="col-index tabular">{index + 1}</td>
                  {#if hasAnyRanks}
                    {const rUrl = $derived(rankIconUrl(row.league_rank))}
                    <td class="col-rank">
                      {#if rUrl}
                        <img
                          src={rUrl}
                          alt={rankLabel(row.league_rank as string | null) ?? ''}
                          title={rankLabel(row.league_rank as string | null) ?? ''}
                          class="rank-icon"
                          width="22"
                          height="22"
                          loading="lazy"
                          decoding="async"
                        />
                      {:else}
                        <span class="dash">—</span>
                      {/if}
                    </td>
                  {/if}
                  <td class={['col-player', { sorted: sortKey === 'player_name' }]}>
                    {#if row.profile_id}
                      <a class="player-link" href={resolve(`players/${row.profile_id}`)}>
                        {rowName(row)}
                      </a>
                    {:else}
                      <!-- unclaimedHref() returns a resolve()-built URL with a query string -->
                      <a
                        class="player-link player-link-unclaimed"
                        href={unclaimedHref(String(row.player_name ?? 'Player'))}
                        title="Unclaimed player"
                      >
                        {rowName(row)}
                      </a>
                    {/if}
                  </td>
                  {#each shownColumns as col (col.key)}
                    <td
                      class={[
                        'col-stat',
                        {
                          'col-agents': col.key === 'agents',
                          tabular: col.key !== 'agents',
                          sorted: sortKey === col.key,
                        },
                      ]}
                    >
                      {#if col.key === 'agents'}
                        {const agents = $derived(row.agentList)}
                        {#if agents.length === 0}
                          <span class="dash">—</span>
                        {:else}
                          <div class="agents-icons" title={agents.join(', ')}>
                            <!-- Phones show the top agent and a count; wider screens show up to four. -->
                            {#each agents.slice(0, MAX_AGENT_ICONS) as agent, i (agent)}
                              {const url = $derived(agentIconUrl(agent))}
                              {#if url}
                                <img
                                  src={url}
                                  alt={agent}
                                  class={['agent-icon', { 'agent-extra': i > 0 }]}
                                  width="18"
                                  height="18"
                                  loading="lazy"
                                  decoding="async"
                                />
                              {:else}
                                <span class={['agent-fallback', { 'agent-extra': i > 0 }]}>
                                  {agent.slice(0, 3).toUpperCase()}
                                </span>
                              {/if}
                            {/each}
                            {#if agents.length > MAX_AGENT_ICONS}
                              <span class="agent-more agent-more-wide"
                                >+{agents.length - MAX_AGENT_ICONS}</span
                              >
                            {/if}
                            {#if agents.length > 1}
                              <span class="agent-more agent-more-phone">+{agents.length - 1}</span>
                            {/if}
                          </div>
                        {/if}
                      {:else}
                        {fmt(row[col.key], col.digits)}
                      {/if}
                    </td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <div class="table-foot">
          <span>{footCount}</span>
          <span>{sortNote}</span>
        </div>
      {/if}

      {#if isFullSeason}
        <section class="sheet-section" aria-labelledby="chart-title">
          <div class="sheet-head chart-head">
            <h2 class="sheet-title" id="chart-title">ACS vs KAST</h2>
            <span class="sheet-note">Same filters as the table</span>
            <button
              type="button"
              class="tool-btn chart-toggle"
              aria-expanded={chartOpen}
              aria-controls="stats-chart"
              onclick={() => (chartOpen = !chartOpen)}
            >
              {chartOpen ? 'Hide chart' : 'Show chart'}
            </button>
          </div>
          {#if showGraphs}
            <div class="sheet-body chart-body" id="stats-chart">
              {#if scatterPoints.length === 0}
                <EmptyState
                  size="sm"
                  title="Nothing to plot"
                  text="No players with ACS and KAST match these filters."
                />
              {:else}
                <!-- Brings in d3, so it loads only once the chart is opened. -->
                {#await import('#lib/components/stats/AcsKastScatter.svelte') then { default: AcsKastScatter }}
                  <AcsKastScatter points={scatterPoints} highlightKey={foundPointKey} />
                {:catch}
                  <EmptyState
                    size="sm"
                    title="Couldn't load the chart"
                    text="Refresh the page to try again."
                  />
                {/await}
              {/if}
            </div>
          {/if}
        </section>
      {/if}
    </div>
  </div>
</PageContainer>

<style src="./page.css"></style>
