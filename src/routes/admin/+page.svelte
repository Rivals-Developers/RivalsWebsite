<script lang="ts">
  import { SignupsAdmin, type AdminMessages } from '#lib/admin/signups.svelte.ts'
  import { byLabel } from '#lib/admin/options.ts'
  import { ModerationAdmin } from '#lib/admin/moderation.svelte.ts'
  import { AccoladesAdmin } from '#lib/admin/accolades.svelte.ts'
  import PageContainer from '#lib/components/PageContainer.svelte'
  import { fromDatetimeLocal, teamName, toDatetimeLocal } from '#lib/admin/match-ui.ts'
  import type { RosterRole } from '#lib/teams/roles.ts'
  import {
    AdminRequestError,
    adminDashboardFetchAdapter,
    adminFormRequest,
    adminJsonRequest,
  } from '#lib/admin/api.ts'
  import { createAdminDashboardState } from '#lib/admin/dashboard/state.ts'
  import { readLeaderboardCsvFile } from '#lib/admin/leaderboard-csv.ts'
  import {
    buildApprovedTeamOptions,
    filterAdminMatches,
    normalizeSearchValue,
    profileLabel,
  } from '#lib/admin/ui.ts'
  import { refreshAll } from '$app/navigation'
  import { shrinkLogo } from '#lib/images/shrink-logo.ts'
  import AdminDashboardShell from '#lib/components/admin/AdminDashboardShell.svelte'
  import AdminActionConfirmationModal from '#lib/components/admin/AdminActionConfirmationModal.svelte'
  import type {
    ApprovedTeamEntry,
    SeasonMatchEntry,
    SeasonTeamEntry,
    AdminMatch,
    AdminPageDataExtras,
    AdminSeason,
    AdminTabId,
    AdminUser,
    BestOfValue,
    HallOfFameEntry,
    HallOfFameFormState,
    MatchEditState,
    MatchStreamFormState,
    PendingActionConfirmation,
    PendingRoleChange,
    SeasonEditState,
    TeamEditState,
  } from '#lib/admin/types.ts'
  import { resolveSeasonProfile } from '#lib/seasons/profile.ts'
  import { resolveSeasonSchedule } from '#lib/seasons/schedule.ts'
  import { resolveMapPoolMode, resolveRetiredMaps } from '#lib/seasons/mapPool.ts'
  import { seasonMvpName } from '#lib/seasons/mvp.ts'
  import {
    isAdminTab,
    setAdminSeasonCookie,
    setAdminTabCookie,
    tabNeedsUsers,
  } from '#lib/admin/view.ts'
  import { loadAdminTabComponent, type AdminTabComponents } from '#lib/admin/tab-components.ts'
  import type { PickemTabData, SeasonTabOptions } from '#lib/server/admin/dashboard.ts'
  import { readRememberedAdminSeason, rememberAdminSeason } from '#lib/admin/remembered-season.ts'
  import { onMount, tick } from 'svelte'
  import type { PageData, PageProps } from './$types'

  let { data: pageData }: PageProps = $props()

  /** Server load plus optional fields referenced before client fetch populates them. */
  type AdminPageData = PageData & AdminPageDataExtras

  const data = $derived(pageData as AdminPageData)
  const dashboardState = createAdminDashboardState({ fetchAdapter: adminDashboardFetchAdapter })

  // The server picks the opening tab and season from cookies (or a `?tab=` link),
  // so its render is already the view the admin left.
  const getInitialTab = () => data.tab
  let activeTab = $state<AdminTabId>(getInitialTab())
  let isLoading = $state(false)

  const getInitialTabComponents = (): AdminTabComponents => data.tabComponents
  let tabComponents = $state.raw<AdminTabComponents>(getInitialTabComponents())

  /** localStorage keeps the tab too, from before the cookie existed. */
  const ACTIVE_TAB_STORAGE_KEY = 'admin:activeTab'

  function selectTab(tab: AdminTabId) {
    activeTab = tab
    setAdminTabCookie(tab)
    try {
      localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab)
    } catch {
      // Ignore storage failures (private mode, quota) — the tab still switches.
    }
    void openTab(tab)
  }

  /** Fetches whatever a tab still needs: its code, then rows no earlier tab loaded. */
  async function openTab(tab: AdminTabId) {
    if (tabNeedsUsers(tab) && !usersLoaded) void loadUsers()
    if (tab === 'seasons' && !seasonOptions) void loadSeasonOptions()
    if (tab === 'pickems' && !pickemTab) void loadPickemTab()
    if (tab === 'accolades' && !accoladesAdmin.accoladesLoaded) accoladesAdmin.loadAccolades()
    if (tab === 'hall-of-fame' && !hallOfFameLoaded) loadHallOfFame()
    if (tab === 'moderation' && !moderationAdmin.commentReportsLoaded)
      moderationAdmin.loadCommentReports()
    if (tab === 'moderation' && !moderationAdmin.reviewFlagsLoaded)
      moderationAdmin.loadReviewFlags()
    if (tab === 'moderation' && !moderationAdmin.bugReportsLoaded) moderationAdmin.loadBugReports()
    if (tab === 'signups' && !signupsAdmin.signupsLoaded) signupsAdmin.loadSignups()

    if (tabComponents[tab]) return
    try {
      const loaded = await loadAdminTabComponent(tab)
      tabComponents = { ...tabComponents, ...loaded }
    } catch {
      // Usually a deploy replaced the files this page was built with.
      errorMessage = 'Could not open that tab. Reload the page and try again.'
    }
  }

  onMount(() => {
    // Deep links (`?tab=matches&match=<id>`, `?tab=teams&team=<id>`) from the
    // public match/team pages win over the remembered tab.
    const params = new URL(window.location.href).searchParams
    const linkedTab = params.get('tab')
    if (isAdminTab(linkedTab)) {
      selectTab(linkedTab)
      const matchId = params.get('match')
      const teamId = params.get('team')
      if (linkedTab === 'matches' && matchId) void focusAdminMatch(matchId)
      if (linkedTab === 'teams' && teamId) void focusAdminTeam(teamId)
      return
    }

    let stored: string | null = null
    try {
      stored = localStorage.getItem(ACTIVE_TAB_STORAGE_KEY)
    } catch {
      // Ignore — keep the tab the server chose.
    }
    // Differs only when the cookie is missing: the first visit since it was
    // added, or after it was cleared. Selecting the tab writes it.
    if (isAdminTab(stored) && stored !== activeTab) selectTab(stored)
    else void openTab(activeTab)

    const rememberedSeason = readRememberedAdminSeason(
      matchSeasonOptions.map((option) => option.value)
    )
    if (rememberedSeason !== null && rememberedSeason !== adminMatchSeasonId) {
      setAdminSeasonCookie(rememberedSeason)
      void onMatchSeasonChange(rememberedSeason)
    }
  })

  async function scrollToAdminCard(elementId: string) {
    await tick()
    document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  /** Opens one match's editor: widens filters until it is listed, expands it, scrolls to it. */
  async function focusAdminMatch(matchId: string) {
    if (!matches.some((m) => m.id === matchId) && adminMatchSeasonId !== '') {
      // The list is scoped to one season; the linked match may be in another.
      await onMatchSeasonChange('')
    }
    const match = matches.find((m) => m.id === matchId)
    if (!match) {
      errorMessage = 'That match could not be found in the admin list.'
      return
    }
    matchSearchQuery = ''
    if (match.status === 'completed') showCompletedAdminMatches = true
    expandedAdminMatchId = matchId
    void fetchMatchMaps(matchId)
    await scrollToAdminCard(`admin-match-${matchId}`)
  }

  /** Scrolls to one team's edit card, clearing the search and season filter if they hide it. */
  async function focusAdminTeam(teamId: string) {
    if (!approvedTeams.some((t) => t.id === teamId) && adminMatchSeasonId !== '') {
      await onMatchSeasonChange('')
    }
    if (!approvedTeams.some((t) => t.id === teamId)) {
      errorMessage = 'That team could not be found in the admin list.'
      return
    }
    teamsSearch = ''
    await scrollToAdminCard(`admin-team-${teamId}`)
  }
  let errorMessage = $state<string | null>(null)
  let successMessage = $state<string | null>(null)
  /** Shown while a slow save is running. */
  let busyMessage = $state<string | null>(null)

  const getInitialUsers = () => data.users
  const getInitialPickemTab = () => data.pickemTab
  const getInitialSeasons = () => data.seasons || []
  const getInitialApprovedTeams = () => data.approvedTeams || []
  const getInitialSeasonTeams = () => data.seasonTeams || []
  const getInitialMatches = () => data.matches || []
  const getInitialSeasonId = () => data.seasonId

  let users = $state<AdminUser[]>(getInitialUsers() ?? [])
  /** False until a tab that needs the user list has loaded it. */
  let usersLoaded = $state(getInitialUsers() !== null)
  let pickemTab = $state.raw<PickemTabData | null>(getInitialPickemTab())
  let seasonOptions = $state.raw<SeasonTabOptions | null>(null)
  /** Starts true: the Seasons tab fetches its options as soon as it opens. */
  let seasonOptionsLoading = $state(true)
  let seasons = $state<AdminSeason[]>(getInitialSeasons())
  let approvedTeams = $state<ApprovedTeamEntry[]>(getInitialApprovedTeams() as ApprovedTeamEntry[])
  let seasonTeams = $state<SeasonTeamEntry[]>(getInitialSeasonTeams() as SeasonTeamEntry[])
  let matches = $state<AdminMatch[]>(getInitialMatches())
  let adminMatchSeasonId = $state<string>(getInitialSeasonId())
  let matchSearchQuery = $state('')
  let showCompletedAdminMatches = $state(false)
  let createSeasonCode = $state('')
  let createSeasonName = $state('')
  let createSeasonKind = $state<'rivals' | 'external'>('rivals')
  let createSeasonStartsOn = $state('')
  let createSeasonEndsOn = $state('')
  let createSeasonIsActive = $state(false)
  let isCreatingSeason = $state(false)
  let seasonEditForm = $state<Record<string, SeasonEditState>>({})

  const approvedTeamOptions = $derived(buildApprovedTeamOptions(approvedTeams ?? []))

  const matchSeasonOptions = $derived.by(() => {
    const opts: Array<{ value: string; label: string }> = [{ value: '', label: 'All seasons' }]
    for (const s of seasons) {
      opts.push({
        value: s.id,
        label: `${s.name}${s.is_active ? ' (Active)' : ''}`,
      })
    }
    opts.push({ value: '__none__', label: 'No season' })
    return opts
  })

  let createMatchTeamAId = $state('')
  let createMatchTeamBId = $state('')
  let createMatchBestOf = $state<BestOfValue>('3')
  let createMatchScheduledAt = $state('')
  // Kept between creates so a run of same-stage matches doesn't need re-picking.
  let createMatchStage = $state('')
  let isCreatingMatch = $state(false)
  let expandedAdminMatchId = $state<string | null>(null)
  let matchMapsCache = $state<
    Record<
      string,
      Array<{ id: string; map_order: number; map_name: string | null; is_voided: boolean }>
    >
  >({})
  let matchMapsLoading = $state<Record<string, boolean>>({})

  // ---- Hall of Fame ----
  const blankHallOfFameForm = (): HallOfFameFormState => ({
    entryType: 'record',
    title: '',
    description: '',
    statValue: '',
    statLabel: '',
    mediaUrl: '',
    playerName: '',
    profileId: '',
    teamId: '',
    seasonId: '',
    isPublished: true,
    sortOrder: '0',
  })

  let hallOfFameEntries = $state<HallOfFameEntry[]>([])
  let hallOfFameLoaded = $state(false)
  let hallOfFameEditForm = $state<Record<string, HallOfFameFormState>>({})
  let processingHallOfFameId = $state<string | null>(null)

  /** Options shared by the create and edit forms. Blank entry clears the field. */
  const hofTeamOptions = $derived([
    { value: '', label: '— None —' },
    ...(approvedTeams ?? []).map((t) => ({
      value: t.id,
      label: t.name + (t.tag ? ` (${t.tag})` : ''),
    })),
  ])

  // Users with a profile; `users` also lists never-logged-in players, who
  // cannot be picked anywhere a profile id is stored.
  const profileUsers = $derived(users.filter((u) => !u.unclaimed))

  const hofPlayerOptions = $derived([
    { value: '', label: '— None —' },
    ...profileUsers
      .map((u) => ({
        value: u.id,
        label: u.display_name ?? 'Player',
      }))
      .sort(byLabel),
  ])

  const hofSeasonOptions = $derived([
    { value: '', label: '— None —' },
    ...(seasons ?? []).map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` })),
  ])

  async function loadHallOfFame() {
    try {
      const result = await adminJsonRequest<{ entries?: HallOfFameEntry[] }>(
        '/api/admin/hall-of-fame',
        { fallbackMessage: 'Failed to load hall of fame entries' }
      )
      hallOfFameEntries = result.entries ?? []
      hallOfFameLoaded = true
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to load hall of fame entries'
    }
  }

  /** Map a form state onto the API request body. */
  function hallOfFameBody(state: HallOfFameFormState) {
    return {
      entryType: state.entryType,
      title: state.title,
      description: state.description || null,
      statValue: state.statValue || null,
      statLabel: state.statLabel || null,
      mediaUrl: state.mediaUrl || null,
      playerName: state.playerName || null,
      profileId: state.profileId || null,
      teamId: state.teamId || null,
      seasonId: state.seasonId || null,
      isPublished: state.isPublished,
      sortOrder: Number(state.sortOrder) || 0,
    }
  }

  async function saveHallOfFameEntry(entryId: string) {
    const state = hallOfFameEditForm[entryId]
    if (!state) return

    processingHallOfFameId = entryId
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest('/api/admin/hall-of-fame', {
        method: 'PATCH',
        body: { id: entryId, ...hallOfFameBody(state) },
        fallbackMessage: 'Failed to update entry',
      })
      successMessage = 'Entry updated.'
      await loadHallOfFame()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update entry'
    } finally {
      processingHallOfFameId = null
    }
  }

  async function deleteHallOfFameEntry(entryId: string, title: string) {
    if (!window.confirm(`Delete "${title}" from the Hall of Fame?`)) return

    processingHallOfFameId = entryId
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest(`/api/admin/hall-of-fame?id=${encodeURIComponent(entryId)}`, {
        method: 'DELETE',
        fallbackMessage: 'Failed to delete entry',
      })
      successMessage = 'Entry deleted.'
      await loadHallOfFame()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to delete entry'
    } finally {
      processingHallOfFameId = null
    }
  }

  // ---- Player signups ----
  /** The page's banners, handed to the per-tab controllers. */
  const adminMessages: AdminMessages = {
    get error() {
      return errorMessage
    },
    set error(value) {
      errorMessage = value
    },
    get success() {
      return successMessage
    },
    set success(value) {
      successMessage = value
    },
  }
  const signupsAdmin = new SignupsAdmin(adminMessages, () => refreshPendingCounts())

  const accoladesAdmin = new AccoladesAdmin(adminMessages)

  // ---- Moderation: comment reports, data flags, bug reports ----
  const moderationAdmin = new ModerationAdmin(adminMessages, () => refreshPendingCounts())

  /*
   * Tab badges come from server-side counts, never from the loaded rows: the
   * Moderation and Signups lists are lazy and filtered by status, so counting
   * them read zero before the tab was opened and again whenever the filter
   * left "pending". The Signups count also covers the alternate Riot accounts
   * panel, which loads its own rows. Seeded from the page load and re-read
   * after every action that can change a queue.
   */
  // Writable derived: resets to fresh server counts whenever page data is invalidated.
  let pendingCounts = $derived({ ...data.pendingCounts })

  async function refreshPendingCounts() {
    try {
      pendingCounts = await adminJsonRequest<typeof pendingCounts>('/api/admin/pending-counts', {
        fallbackMessage: 'Failed to load pending counts',
      })
    } catch (err) {
      // Badges keep their last value; a stale count is not worth an error banner.
      console.warn('Failed to refresh pending counts:', err)
    }
  }

  const moderationBadge = $derived(pendingCounts.moderation)
  const signupsBadge = $derived(pendingCounts.signups)
  /** Drives the browser-tab title. */
  const pendingTotal = $derived(moderationBadge + signupsBadge)

  function updateHallOfFameEditForm(entryId: string, patch: Partial<HallOfFameFormState>) {
    const entry = hallOfFameEntries.find((e) => e.id === entryId)
    const current =
      hallOfFameEditForm[entryId] ??
      (entry
        ? {
            entryType: entry.entry_type,
            title: entry.title,
            description: entry.description ?? '',
            statValue: entry.stat_value ?? '',
            statLabel: entry.stat_label ?? '',
            mediaUrl: entry.media_url ?? '',
            playerName: entry.player_name ?? '',
            profileId: entry.profile_id ?? '',
            teamId: entry.team_id ?? '',
            seasonId: entry.season_id ?? '',
            isPublished: entry.is_published,
            sortOrder: String(entry.sort_order ?? 0),
          }
        : blankHallOfFameForm())

    hallOfFameEditForm = {
      ...hallOfFameEditForm,
      [entryId]: { ...current, ...patch },
    }
  }

  const filteredAdminMatches = $derived(
    filterAdminMatches(matches ?? [], matchSearchQuery, showCompletedAdminMatches)
  )

  async function fetchMatchMaps(matchId: string) {
    if (matchMapsCache[matchId] || matchMapsLoading[matchId]) return
    matchMapsLoading = { ...matchMapsLoading, [matchId]: true }
    try {
      const result = await adminJsonRequest<{ maps?: (typeof matchMapsCache)[string] }>(
        `/api/admin/matches/${matchId}/maps`,
        { fallbackMessage: 'Failed to load match maps' }
      )
      matchMapsCache = { ...matchMapsCache, [matchId]: result.maps ?? [] }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to load match maps'
    } finally {
      matchMapsLoading = { ...matchMapsLoading, [matchId]: false }
    }
  }

  async function toggleMapVoided(matchId: string, mapId: string, currentVoided: boolean) {
    try {
      await adminJsonRequest(`/api/admin/matches/${matchId}`, {
        method: 'PATCH',
        body: { action: 'toggle_map_voided', mapId, isVoided: !currentVoided },
        fallbackMessage: 'Failed to update map',
      })
      const maps = matchMapsCache[matchId] ?? []
      matchMapsCache = {
        ...matchMapsCache,
        [matchId]: maps.map((map) =>
          map.id === mapId ? { ...map, is_voided: !currentVoided } : map
        ),
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update map'
    }
  }

  let createTeamName = $state('')
  let createTeamTag = $state('')
  let createTeamLogoFile = $state<File | null>(null)
  let isCreatingTeam = $state(false)

  /** `profileId` is set when the admin picks a suggested player, and wins over the typed name. */
  type AddPlayerState = { playerName: string; roles: RosterRole[]; profileId: string | null }

  let addPlayerForm = $state<Record<string, AddPlayerState>>({})
  let teamEditForm = $state<Record<string, TeamEditState>>({})
  let teamLogoFileById = $state<Record<string, File | null>>({})

  function updateAddPlayerForm(teamId: string, patch: Partial<AddPlayerState>) {
    const current = addPlayerForm[teamId] ?? { playerName: '', roles: ['player'], profileId: null }
    addPlayerForm = {
      ...addPlayerForm,
      [teamId]: {
        ...current,
        ...patch,
      },
    }
  }

  $effect(() => {
    // Ensure per-team form state exists without mutating during render.
    const ids = new Set((approvedTeams ?? []).map((t) => t.id))
    const next: Record<string, AddPlayerState> = {}
    for (const id of ids) {
      next[id] = addPlayerForm[id] ?? { playerName: '', roles: ['player'], profileId: null }
    }
    // Preserve object identity when no changes.
    const prevKeys = Object.keys(addPlayerForm)
    const nextKeys = Object.keys(next)
    const changed =
      prevKeys.length !== nextKeys.length ||
      nextKeys.some(
        (k) =>
          !addPlayerForm[k] ||
          addPlayerForm[k].playerName !== next[k].playerName ||
          addPlayerForm[k].roles !== next[k].roles
      )
    if (changed) addPlayerForm = next
  })

  function updateTeamEditForm(teamId: string, patch: Partial<TeamEditState>) {
    const current =
      teamEditForm[teamId] ??
      ({
        name: '',
        tag: '',
        status: 'active',
        discordRoleId: '',
      } as const)
    teamEditForm = {
      ...teamEditForm,
      [teamId]: {
        ...current,
        ...patch,
      },
    }
  }

  $effect(() => {
    const next: Record<string, TeamEditState> = {}
    const nextLogos: Record<string, File | null> = {}
    for (const team of approvedTeams ?? []) {
      next[team.id] = teamEditForm[team.id] ?? {
        name: team.name ?? '',
        tag: team.tag ?? '',
        status: team.status ?? 'active',
        discordRoleId: team.discord_role_id ?? '',
      }
      nextLogos[team.id] = teamLogoFileById[team.id] ?? null
    }
    const teamKeys = Object.keys(next)
    const currentKeys = Object.keys(teamEditForm)
    const teamChanged =
      teamKeys.length !== currentKeys.length ||
      teamKeys.some(
        (key) => JSON.stringify(teamEditForm[key] ?? {}) !== JSON.stringify(next[key] ?? {})
      )
    if (teamChanged) teamEditForm = next

    const logoKeys = Object.keys(nextLogos)
    const currentLogoKeys = Object.keys(teamLogoFileById)
    const logoChanged =
      logoKeys.length !== currentLogoKeys.length ||
      logoKeys.some((key) => teamLogoFileById[key] !== nextLogos[key])
    if (logoChanged) teamLogoFileById = nextLogos
  })

  let createTeamLogoInput = $state<HTMLInputElement | null>(null)

  let finalizeForm = $state<
    Record<string, { teamAScore: string; teamBScore: string; winnerTeamId: string }>
  >({})
  let matchEditForm = $state<Record<string, MatchEditState>>({})
  let streamForm = $state<Record<string, MatchStreamFormState>>({})
  let existingStreamForm = $state<Record<string, MatchStreamFormState>>({})
  let vodForm = $state<Record<string, string>>({})

  function updateFinalizeForm(
    matchId: string,
    patch: Partial<{ teamAScore: string; teamBScore: string; winnerTeamId: string }>
  ) {
    const current =
      finalizeForm[matchId] ?? ({ teamAScore: '0', teamBScore: '0', winnerTeamId: '' } as const)
    finalizeForm = {
      ...finalizeForm,
      [matchId]: {
        ...current,
        ...patch,
      },
    }
  }

  $effect(() => {
    const ids = new Set((matches ?? []).map((m) => m.id))
    const next: Record<string, { teamAScore: string; teamBScore: string; winnerTeamId: string }> =
      {}
    for (const m of matches ?? []) {
      const prev = finalizeForm[m.id]
      next[m.id] = prev ?? {
        teamAScore: String(m.team_a_score ?? 0),
        teamBScore: String(m.team_b_score ?? 0),
        winnerTeamId: m.winner_team_id ?? m.team_a_id,
      }
    }

    const prevKeys = Object.keys(finalizeForm)
    const nextKeys = Object.keys(next)
    const changed =
      prevKeys.length !== nextKeys.length ||
      nextKeys.some(
        (k) =>
          !finalizeForm[k] ||
          finalizeForm[k].teamAScore !== next[k].teamAScore ||
          finalizeForm[k].teamBScore !== next[k].teamBScore ||
          finalizeForm[k].winnerTeamId !== next[k].winnerTeamId
      ) ||
      prevKeys.some((k) => !ids.has(k))
    if (changed) finalizeForm = next
  })

  function updateMatchEditForm(matchId: string, patch: Partial<MatchEditState>) {
    const current =
      matchEditForm[matchId] ??
      ({
        teamAId: '',
        teamBId: '',
        bestOf: '3',
        status: 'scheduled',
        scheduledAt: '',
        teamAScore: '0',
        teamBScore: '0',
        winnerTeamId: '',
        mapVetoes: '',
        designation: '',
        stage: '',
        outOfGroup: false,
      } as const)
    matchEditForm = {
      ...matchEditForm,
      [matchId]: {
        ...current,
        ...patch,
      },
    }
  }

  $effect(() => {
    const next: Record<string, MatchEditState> = {}
    for (const match of matches ?? []) {
      next[match.id] = matchEditForm[match.id] ?? {
        teamAId: match.team_a_id,
        teamBId: match.team_b_id,
        bestOf: String(match.best_of ?? 3),
        status: match.status ?? 'scheduled',
        scheduledAt: toDatetimeLocal(match.scheduled_at),
        teamAScore: String(match.team_a_score ?? 0),
        teamBScore: String(match.team_b_score ?? 0),
        winnerTeamId: match.winner_team_id ?? '',
        mapVetoes: Array.isArray(match.metadata?.map_vetoes)
          ? match.metadata.map_vetoes.join('\n')
          : '',
        designation: (match.metadata?.designation as string | undefined) ?? '',
        stage: match.stage ?? '',
        outOfGroup: match.metadata?.out_of_group === true,
      }
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(matchEditForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some(
        (key) => JSON.stringify(matchEditForm[key] ?? {}) !== JSON.stringify(next[key] ?? {})
      )
    if (changed) matchEditForm = next
  })

  $effect(() => {
    const next: Record<string, MatchStreamFormState> = {}
    for (const match of matches ?? []) {
      next[match.id] = streamForm[match.id] ?? {
        platform: 'twitch',
        streamUrl: '',
        displayName: '',
        status: match.status === 'live' ? 'live' : 'scheduled',
        isPrimary: !(match.streams?.length > 0),
      }
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(streamForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some((key) => JSON.stringify(streamForm[key] ?? {}) !== JSON.stringify(next[key] ?? {}))
    if (changed) streamForm = next
  })

  $effect(() => {
    const next: Record<string, MatchStreamFormState> = {}
    for (const match of matches ?? []) {
      for (const stream of match.streams ?? []) {
        next[stream.id] = existingStreamForm[stream.id] ?? {
          platform: stream.platform ?? 'twitch',
          streamUrl: stream.stream_url ?? '',
          displayName:
            typeof stream.metadata?.display_name === 'string' ? stream.metadata.display_name : '',
          status: stream.status ?? 'scheduled',
          isPrimary: Boolean(stream.is_primary),
        }
      }
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(existingStreamForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some(
        (key) => JSON.stringify(existingStreamForm[key] ?? {}) !== JSON.stringify(next[key] ?? {})
      )
    if (changed) existingStreamForm = next
  })

  $effect(() => {
    const next: Record<string, string> = {}
    for (const match of matches ?? []) {
      next[match.id] = vodForm[match.id] ?? match.vod_url ?? ''
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(vodForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some((key) => (vodForm[key] ?? '') !== (next[key] ?? ''))
    if (changed) vodForm = next
  })

  $effect(() => {
    const next: Record<string, SeasonEditState> = {}
    for (const season of seasons ?? []) {
      const profile = resolveSeasonProfile(season.metadata as Record<string, unknown> | null)
      next[season.id] = seasonEditForm[season.id] ?? {
        code: season.code ?? '',
        name: season.name ?? '',
        kind: season.kind === 'external' ? 'external' : 'rivals',
        startsOn: season.starts_on ?? '',
        endsOn: season.ends_on ?? '',
        isActive: Boolean(season.is_active),
        signupsOpen: Boolean(season.signups_open),
        calculatorOpensAt: toDatetimeLocal(season.calculator_opens_at),
        summary: season.summary ?? '',
        winnerTeamId: season.winner_team_id ?? '',
        runnerUpTeamId: season.runner_up_team_id ?? '',
        thirdPlaceTeamId: season.third_place_team_id ?? '',
        mvpProfileId: season.mvp_profile_id ?? '',
        mvpName: seasonMvpName(season.metadata),
        championClipUrl: season.champion_clip_url ?? '',
        finalLeaderboardBatchId: season.final_leaderboard_batch_id ?? '',
        mapPool: Array.isArray(season.metadata?.map_pool)
          ? (season.metadata.map_pool as unknown[]).filter(
              (name): name is string => typeof name === 'string'
            )
          : [],
        mapPoolMode: resolveMapPoolMode(season.metadata as Record<string, unknown> | null),
        mapPoolRetired: resolveRetiredMaps(season.metadata as Record<string, unknown> | null),
        sections: profile.sections,
        links: profile.links,
        schedule: resolveSeasonSchedule(season.metadata as Record<string, unknown> | null),
      }
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(seasonEditForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some(
        (key) => JSON.stringify(seasonEditForm[key] ?? {}) !== JSON.stringify(next[key] ?? {})
      )
    if (changed) seasonEditForm = next
  })

  // Role change confirmation
  let showRoleConfirmation = $state(false)
  let pendingRoleChange = $state<PendingRoleChange | null>(null)
  let isUpdatingRole = $state(false)
  let usersSearch = $state('')
  let userDisplayNameForm = $state<Record<string, string>>({})
  let teamsSearch = $state('')
  let processingTeamId = $state<string | null>(null)
  let showActionConfirmation = $state(false)
  let pendingActionConfirmation = $state<PendingActionConfirmation | null>(null)

  const displayedUsers = $derived.by(() => {
    const search = normalizeSearchValue(usersSearch)
    return users.filter((user) => {
      if (!search) return true
      const haystack =
        `${user.display_name ?? ''} ${user.riot_id ?? ''} ${(user.aliases ?? []).join(' ')} ${user.role ?? ''}`.toLowerCase()
      return haystack.includes(search)
    })
  })

  $effect(() => {
    const next: Record<string, string> = {}
    for (const user of users ?? []) {
      next[user.id] = userDisplayNameForm[user.id] ?? user.display_name ?? ''
    }
    const keys = Object.keys(next)
    const currentKeys = Object.keys(userDisplayNameForm)
    const changed =
      keys.length !== currentKeys.length ||
      keys.some((key) => (userDisplayNameForm[key] ?? '') !== (next[key] ?? ''))
    if (changed) userDisplayNameForm = next
  })

  const displayedApprovedTeams = $derived.by(() => {
    const search = normalizeSearchValue(teamsSearch)
    return approvedTeams.filter((team) => {
      if (!search) return true
      const captain = profileLabel(team.captain_profile)
      const haystack = `${team.name ?? ''} ${team.tag ?? ''} ${captain}`.toLowerCase()
      return haystack.includes(search)
    })
  })

  async function loadUsers() {
    try {
      const result = await adminJsonRequest<{ users: AdminUser[] }>('/api/admin/users', {
        fallbackMessage: 'Failed to fetch users',
      })
      users = result.users
      usersLoaded = true
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to fetch users'
    }
  }

  async function loadPickemTab() {
    try {
      pickemTab = await adminJsonRequest<PickemTabData>('/api/admin/pickems', {
        fallbackMessage: "Failed to load pick'ems",
      })
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : "Failed to load pick'ems"
    }
  }

  async function loadSeasonOptions() {
    seasonOptionsLoading = true
    try {
      seasonOptions = await adminJsonRequest<SeasonTabOptions>('/api/admin/seasons/options', {
        fallbackMessage: 'Failed to load season options',
      })
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to load season options'
    } finally {
      seasonOptionsLoading = false
    }
  }

  /**
   * Pick'ems, accolades, hall of fame, moderation and signups are not part of
   * `fetchDashboardData` — they were added after it and fetch themselves the
   * first time their tab is opened, guarded by a `*Loaded` flag. That guard
   * also meant nothing ever refetched them: Refresh skipped them, and
   * reopening the tab saw them as already loaded, so newly added rows never
   * appeared until a full page reload.
   *
   * Only tabs the admin has actually opened are refreshed, so the rest stay
   * lazy and Refresh does not fan out to every endpoint on the site.
   */
  async function refreshLazyTabs() {
    await Promise.all([
      pickemTab ? loadPickemTab() : Promise.resolve(),
      accoladesAdmin.accoladesLoaded ? accoladesAdmin.loadAccolades() : Promise.resolve(),
      hallOfFameLoaded ? loadHallOfFame() : Promise.resolve(),
      moderationAdmin.commentReportsLoaded
        ? moderationAdmin.loadCommentReports()
        : Promise.resolve(),
      moderationAdmin.reviewFlagsLoaded ? moderationAdmin.loadReviewFlags() : Promise.resolve(),
      moderationAdmin.bugReportsLoaded ? moderationAdmin.loadBugReports() : Promise.resolve(),
      signupsAdmin.signupsLoaded ? signupsAdmin.loadSignups() : Promise.resolve(),
      // Badges cover every queue, opened or not.
      refreshPendingCounts(),
    ])
  }

  async function refreshData() {
    // Kicked off first so it overlaps the core fetch instead of queueing behind it.
    const lazyTabs = refreshLazyTabs()

    await dashboardState.refresh({
      seasonId: adminMatchSeasonId || undefined,
      includeUsers: usersLoaded,
      setLoading: (value) => (isLoading = value),
      setError: (message) => (errorMessage = message),
      replaceData: (dashboardData) => {
        if (dashboardData.users) users = dashboardData.users as AdminUser[]
        seasons = dashboardData.seasons as AdminSeason[]
        approvedTeams = dashboardData.approved as ApprovedTeamEntry[]
        seasonTeams = dashboardData.seasonTeams as SeasonTeamEntry[]
        matches = dashboardData.matches
      },
    })

    // Hold the spinner until the lazy tabs land too — otherwise Refresh reports
    // itself done while the tab being looked at is still showing stale rows.
    isLoading = true
    await lazyTabs
    isLoading = false
  }

  /** A refresh the admin asked for, which also clears the last action's messages. */
  async function reloadData() {
    errorMessage = null
    successMessage = null
    await refreshData()
  }

  async function onMatchSeasonChange(seasonId: string) {
    adminMatchSeasonId = seasonId
    await reloadData()
  }

  /** The Teams/Matches season picker; unlike deep-link widening, this choice is remembered. */
  function pickMatchSeason(seasonId: string) {
    rememberAdminSeason(seasonId)
    void onMatchSeasonChange(seasonId)
  }

  async function finalizeMatch(match: AdminMatch) {
    const state = finalizeForm[match.id] ?? {
      teamAScore: String(match.team_a_score ?? 0),
      teamBScore: String(match.team_b_score ?? 0),
      winnerTeamId: match.winner_team_id ?? match.team_a_id,
    }

    pendingActionConfirmation = dashboardState.buildFinalizeConfirmation(match, state)
    showActionConfirmation = true
  }

  async function executeFinalizeMatch(action: {
    matchId: string
    teamAScore: string
    teamBScore: string
    winnerTeamId: string
  }) {
    errorMessage = null
    successMessage = null

    try {
      const result = await dashboardState.finalizeMatch(action)
      successMessage = result.success ?? 'Match finalized.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to finalize match'
    }
  }

  async function cancelMatch(match: AdminMatch) {
    pendingActionConfirmation = dashboardState.buildCancelConfirmation(match)
    showActionConfirmation = true
  }

  async function executeCancelMatch(matchId: string) {
    errorMessage = null
    successMessage = null

    try {
      const result = await dashboardState.cancelMatch(matchId)
      successMessage = result.success ?? 'Match cancelled.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to cancel match'
    }
  }

  async function createMatch() {
    errorMessage = null
    successMessage = null

    if (!createMatchTeamAId || !createMatchTeamBId) {
      errorMessage = 'Select both teams'
      return
    }
    if (createMatchTeamAId === createMatchTeamBId) {
      errorMessage = 'Teams must be different'
      return
    }

    isCreatingMatch = true
    try {
      const result = await dashboardState.createMatch({
        teamAId: createMatchTeamAId,
        teamBId: createMatchTeamBId,
        bestOf: createMatchBestOf,
        scheduledAt: createMatchScheduledAt,
        stage: createMatchStage,
        // New rows land in whichever season is being viewed, so filtering to a
        // past season is how you backfill its history.
        seasonId: adminMatchSeasonId || undefined,
      })
      if (result.error) {
        errorMessage = result.error
        return
      }

      successMessage = result.success ?? 'Match created.'
      createMatchScheduledAt = ''
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to create match'
    } finally {
      isCreatingMatch = false
    }
  }

  async function createTeam() {
    errorMessage = null
    successMessage = null

    if (!createTeamName.trim()) {
      errorMessage = 'Team name is required'
      return
    }

    isCreatingTeam = true
    try {
      const form = new FormData()
      form.set('name', createTeamName)
      form.set('tag', createTeamTag)
      if (createTeamLogoFile) form.set('logo', await shrinkLogo(createTeamLogoFile))
      // Matches the season currently being viewed, so a past season can be
      // populated with the teams that played in it.
      if (adminMatchSeasonId) form.set('seasonId', adminMatchSeasonId)

      await adminFormRequest('/api/admin/teams', {
        method: 'POST',
        body: form,
        fallbackMessage: 'Failed to create team',
        includeHttpStatusInError: true,
      })

      successMessage = 'Team created.'
      createTeamName = ''
      createTeamTag = ''
      createTeamLogoFile = null
      if (createTeamLogoInput) createTeamLogoInput.value = ''
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to create team'
    } finally {
      isCreatingTeam = false
    }
  }

  async function executeSaveTeamEdits(teamId: string) {
    const state = teamEditForm[teamId]
    if (!state) return

    processingTeamId = teamId
    errorMessage = null
    successMessage = null

    try {
      const form = new FormData()
      form.set('name', state.name ?? '')
      form.set('tag', state.tag ?? '')
      form.set('status', state.status ?? 'active')
      form.set('discordRoleId', state.discordRoleId)
      if (teamLogoFileById[teamId]) form.set('logo', await shrinkLogo(teamLogoFileById[teamId]!))

      await adminFormRequest(`/api/admin/teams/${teamId}`, {
        method: 'PATCH',
        body: form,
        fallbackMessage: 'Failed to update team',
      })

      successMessage = 'Team updated.'
      teamLogoFileById = { ...teamLogoFileById, [teamId]: null }
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update team'
    } finally {
      processingTeamId = null
    }
  }

  async function executeSaveMatchEdits(matchId: string) {
    const state = matchEditForm[matchId]
    if (!state) return

    errorMessage = null
    successMessage = null
    busyMessage = 'Saving match…'

    try {
      const result = await dashboardState.saveMatch(matchId, state, vodForm[matchId] || null)
      busyMessage = null
      successMessage = result.success
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update match'
    } finally {
      busyMessage = null
    }
  }

  async function saveVod(matchId: string) {
    errorMessage = null
    successMessage = null
    busyMessage = 'Saving VOD…'

    try {
      const result = await dashboardState.saveVod(matchId, vodForm[matchId] ?? '')
      busyMessage = null
      successMessage = result.success
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to save the VOD'
    } finally {
      busyMessage = null
    }
  }

  function saveTeamEdits(teamId: string, teamName: string) {
    pendingActionConfirmation = {
      kind: 'save_team',
      teamId,
      title: 'Confirm Team Update',
      message: `Save edits for ${teamName}? This updates public team details and import aliases.`,
      confirmLabel: 'Save Team Changes',
    }
    showActionConfirmation = true
  }

  function saveMatchEdits(matchId: string, match: AdminMatch) {
    pendingActionConfirmation = {
      kind: 'save_match',
      matchId,
      title: 'Confirm Match Update',
      message: `Save edits for ${teamName(match.team_a)} vs ${teamName(match.team_b)}?`,
      confirmLabel: 'Save Match Changes',
    }
    showActionConfirmation = true
  }

  function deleteMatch(matchId: string, match: AdminMatch) {
    pendingActionConfirmation = {
      kind: 'delete_match',
      matchId,
      title: 'Confirm Match Deletion',
      message: `Delete ${teamName(match.team_a)} vs ${teamName(match.team_b)} permanently? This is only for cleanup mistakes and cannot be undone.`,
      confirmLabel: 'Delete Match',
    }
    showActionConfirmation = true
  }

  async function executeDeleteMatch(matchId: string) {
    errorMessage = null
    successMessage = null
    try {
      const result = await dashboardState.deleteMatch(matchId)
      successMessage = result.success
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to delete match'
    }
  }

  async function addMatchStream(matchId: string) {
    const state = streamForm[matchId]
    if (!state?.streamUrl?.trim()) {
      errorMessage = 'Stream URL is required'
      return
    }

    errorMessage = null
    successMessage = null
    try {
      const result = await dashboardState.addMatchStream(matchId, state)
      if (result.error) {
        errorMessage = result.error
        return
      }
      successMessage = result.success ?? 'Stream added.'
      streamForm = {
        ...streamForm,
        [matchId]: {
          platform: state.platform,
          streamUrl: '',
          displayName: '',
          status: state.status,
          isPrimary: false,
        },
      }
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to add stream'
    }
  }

  async function saveExistingMatchStream(matchId: string, streamId: string) {
    const state = existingStreamForm[streamId]
    if (!state?.streamUrl?.trim()) {
      errorMessage = 'Stream URL is required'
      return
    }

    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest(`/api/admin/matches/${matchId}/streams`, {
        method: 'PATCH',
        body: {
          streamId,
          platform: state.platform,
          streamUrl: state.streamUrl,
          displayName: state.displayName,
          status: state.status,
          isPrimary: state.isPrimary,
        },
        fallbackMessage: 'Failed to update stream',
      })
      successMessage = 'Stream updated.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update stream'
    }
  }

  async function createSeason() {
    if (!createSeasonCode.trim() || !createSeasonName.trim()) {
      errorMessage = 'Season code and name are required'
      return
    }

    isCreatingSeason = true
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest('/api/admin/seasons', {
        method: 'POST',
        body: {
          code: createSeasonCode,
          name: createSeasonName,
          kind: createSeasonKind,
          startsOn: createSeasonStartsOn || null,
          endsOn: createSeasonEndsOn || null,
          isActive: createSeasonIsActive,
        },
        fallbackMessage: 'Failed to create season',
      })
      successMessage = 'Season created.'
      createSeasonCode = ''
      createSeasonName = ''
      createSeasonKind = 'rivals'
      createSeasonStartsOn = ''
      createSeasonEndsOn = ''
      createSeasonIsActive = false
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to create season'
    } finally {
      isCreatingSeason = false
    }
  }

  async function saveSeason(seasonId: string) {
    const state = seasonEditForm[seasonId]
    if (!state) return

    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest('/api/admin/seasons', {
        method: 'PATCH',
        body: {
          id: seasonId,
          code: state.code,
          name: state.name,
          kind: state.kind,
          startsOn: state.startsOn || null,
          endsOn: state.endsOn || null,
          isActive: Boolean(state.isActive),
          signupsOpen: Boolean(state.signupsOpen),
          // Converted here so the admin's own timezone is applied, not the server's.
          calculatorOpensAt: fromDatetimeLocal(state.calculatorOpensAt),
          summary: state.summary || null,
          winnerTeamId: state.winnerTeamId || null,
          runnerUpTeamId: state.runnerUpTeamId || null,
          thirdPlaceTeamId: state.thirdPlaceTeamId || null,
          mvpProfileId: state.mvpProfileId || null,
          mvpName: state.mvpName || null,
          championClipUrl: state.championClipUrl || null,
          finalLeaderboardBatchId: state.finalLeaderboardBatchId || null,
          mapPool: state.mapPool ?? [],
          mapPoolMode: state.mapPoolMode,
          mapPoolRetired: state.mapPoolRetired ?? [],
          profile: { sections: state.sections, links: state.links },
          schedule: state.schedule,
        },
        fallbackMessage: 'Failed to update season',
      })
      successMessage = 'Season updated.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update season'
    }
  }

  let logoUploadingSeasonId = $state<string | null>(null)

  async function uploadSeasonLogo(seasonId: string, file: File) {
    logoUploadingSeasonId = seasonId
    errorMessage = null
    successMessage = null
    try {
      const form = new FormData()
      form.set('seasonId', seasonId)
      form.set('logo', await shrinkLogo(file))

      await adminFormRequest('/api/admin/seasons/logo', {
        method: 'POST',
        body: form,
        fallbackMessage: 'Failed to upload season logo',
        includeHttpStatusInError: true,
      })

      successMessage = 'Season logo updated.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to upload season logo'
    } finally {
      logoUploadingSeasonId = null
    }
  }

  async function removeSeasonLogo(seasonId: string, seasonName: string) {
    if (!window.confirm(`Remove the logo for ${seasonName}?`)) return

    logoUploadingSeasonId = seasonId
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest(`/api/admin/seasons/logo?seasonId=${encodeURIComponent(seasonId)}`, {
        method: 'DELETE',
        fallbackMessage: 'Failed to remove season logo',
      })
      successMessage = 'Season logo removed.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to remove season logo'
    } finally {
      logoUploadingSeasonId = null
    }
  }

  let leaderboardUploadingSeasonId = $state<string | null>(null)

  /**
   * Imports a standings CSV straight into the season being edited, then selects
   * the resulting batch in the snapshot picker. The pin itself is part of the
   * season edit form, so it lands on Save like every other field in that block.
   */
  async function uploadSeasonLeaderboardCsv(seasonId: string, file: File) {
    const season = seasons.find((entry) => entry.id === seasonId)
    if (!season) return

    leaderboardUploadingSeasonId = seasonId
    errorMessage = null
    successMessage = null
    try {
      const { mapping, unmappedColumns, rows } = await readLeaderboardCsvFile(file)
      if (rows.length === 0) throw new Error('That CSV has no standings rows')

      const result = await adminJsonRequest<{
        imported: number
        skipped: number
        unmatchedTeams?: string[]
        batchId: string
      }>('/api/admin/leaderboard/import', {
        method: 'POST',
        body: {
          rows,
          seasonId,
          split: 'main',
          // A final snapshot belongs to the season's last day where one is set.
          asOfDate: season.ends_on ?? new Date().toISOString().slice(0, 10),
          sourceFilename: file.name,
          displayName: `${season.name} Final Standings`,
          sourceMapping: mapping,
        },
        fallbackMessage: 'Failed to import standings CSV',
      })

      // Offer the new batch straight away, without refetching the options.
      if (seasonOptions) {
        seasonOptions = {
          ...seasonOptions,
          leaderboardBatches: [
            { id: result.batchId, label: `${season.name} Final Standings` },
            ...seasonOptions.leaderboardBatches.filter((batch) => batch.id !== result.batchId),
          ],
        }
      }

      const current = seasonEditForm[seasonId]
      if (current) {
        seasonEditForm = {
          ...seasonEditForm,
          [seasonId]: { ...current, finalLeaderboardBatchId: result.batchId },
        }
      }

      const unmatched = result.unmatchedTeams ?? []
      const ignoredNote = unmappedColumns.length
        ? ` Ignored columns: ${unmappedColumns.join(', ')}.`
        : ''
      successMessage = unmatched.length
        ? `Imported ${result.imported} rows for ${season.name}; skipped unmatched teams: ${unmatched.join(', ')}.${ignoredNote} Save the season to pin it.`
        : `Imported ${result.imported} rows for ${season.name}.${ignoredNote} Save the season to pin it.`
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to import standings CSV'
    } finally {
      leaderboardUploadingSeasonId = null
    }
  }

  async function savePickem(seasonId: string, body: Record<string, unknown>) {
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest(`/api/admin/pickems/${seasonId}`, {
        method: 'PATCH',
        body,
        fallbackMessage: "Failed to save pick'em",
      })
      successMessage = "Pick'em saved."
      // The nav's Pick'ems link follows the saved status, so page data reloads too.
      await Promise.all([loadPickemTab(), refreshAll()])
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : "Failed to save pick'em"
    }
  }

  function requestUserDisplayNameSave(userId: string, userName: string) {
    const displayName = (userDisplayNameForm[userId] ?? '').trim()
    pendingActionConfirmation = {
      kind: 'save_user_display_name',
      userId,
      userName,
      displayName,
      title: 'Confirm Display Name Update',
      message: displayName
        ? `Show ${userName} as ${displayName} across the site?`
        : `Reset ${userName}'s display name to their Riot name?`,
      confirmLabel: 'Save Display Name',
    }
    showActionConfirmation = true
  }

  async function executeSaveUserDisplayName(userId: string, displayName: string) {
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest('/api/admin/users', {
        method: 'PATCH',
        body: { userId, displayName },
        fallbackMessage: 'Failed to update display name',
      })
      successMessage = 'Display name updated.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update display name'
    }
  }

  function removeMatchStream(matchId: string, streamId: string, label: string) {
    pendingActionConfirmation = {
      kind: 'delete_stream',
      matchId,
      streamId,
      title: 'Confirm Stream Removal',
      message: `Remove stream ${label}? This will remove it from the public match page.`,
      confirmLabel: 'Remove Stream',
    }
    showActionConfirmation = true
  }

  async function executeRemoveMatchStream(matchId: string, streamId: string) {
    errorMessage = null
    successMessage = null
    try {
      await adminJsonRequest(`/api/admin/matches/${matchId}/streams`, {
        method: 'DELETE',
        body: { streamId },
        fallbackMessage: 'Failed to remove stream',
      })
      successMessage = 'Stream removed.'
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to remove stream'
    }
  }

  async function addPlayerToTeam(teamId: string) {
    const state = addPlayerForm[teamId] ?? { playerName: '', roles: ['player'], profileId: null }
    if (!state.playerName.trim()) {
      errorMessage = 'Enter a player name to add'
      return
    }

    errorMessage = null
    successMessage = null

    const send = (transfer: boolean) =>
      adminJsonRequest<{ transferred?: boolean }>('/api/admin/teams/manage', {
        method: 'POST',
        body: {
          teamId,
          playerName: state.playerName.trim(),
          profileId: state.profileId,
          roles: state.roles,
          transfer,
        },
        fallbackMessage: 'Failed to add player',
      })

    try {
      let result: { transferred?: boolean }
      try {
        result = await send(false)
      } catch (err) {
        // Already on another team this event: offer a move, which closes the
        // old roster spot (kept as history) and opens this one.
        const payload = err instanceof AdminRequestError ? err.payload : null
        const fromTeam = (payload as { fromTeam?: string } | null)?.fromTeam ?? 'another team'
        if (
          !(err instanceof AdminRequestError) ||
          err.status !== 409 ||
          !(payload as { transferable?: boolean } | null)?.transferable ||
          !window.confirm(`${err.message}. Move them from ${fromTeam} to this team?`)
        ) {
          throw err
        }
        result = await send(true)
      }

      successMessage = result.transferred ? 'Player moved to team.' : 'Player added to team.'
      updateAddPlayerForm(teamId, { playerName: '', roles: ['player'], profileId: null })
      await refreshData()
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to add player'
    }
  }

  function requestRoleChange(
    userId: string,
    userName: string,
    currentRole: string,
    newRole: string
  ) {
    if (currentRole === newRole) return
    pendingRoleChange = { userId, userName, currentRole, newRole }
    showRoleConfirmation = true
  }

  function cancelRoleChange() {
    showRoleConfirmation = false
    pendingRoleChange = null
  }

  async function confirmRoleChange() {
    if (!pendingRoleChange) return

    isUpdatingRole = true
    errorMessage = null

    try {
      await adminJsonRequest('/api/admin/users', {
        method: 'PATCH',
        body: {
          userId: pendingRoleChange.userId,
          newRole: pendingRoleChange.newRole,
        },
        fallbackMessage: 'Failed to update role',
      })

      // Update local state
      users = users.map((u) =>
        u.id === pendingRoleChange!.userId ? { ...u, role: pendingRoleChange!.newRole } : u
      )

      successMessage = `Updated ${pendingRoleChange.userName} to ${pendingRoleChange.newRole}.`

      showRoleConfirmation = false
      pendingRoleChange = null
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to update role'
    } finally {
      isUpdatingRole = false
    }
  }

  function removeApprovedTeam(teamId: string, teamName: string) {
    pendingActionConfirmation = {
      kind: 'remove_team',
      teamId,
      teamName,
      title: 'Confirm Team Removal',
      message: `Are you sure you want to remove approved team "${teamName}"? This will deactivate roster memberships.`,
      confirmLabel: 'Remove Team',
    }
    showActionConfirmation = true
  }

  async function executeRemoveApprovedTeam(teamId: string, teamName: string) {
    processingTeamId = teamId
    errorMessage = null
    successMessage = null

    try {
      await adminJsonRequest('/api/admin/teams/manage', {
        method: 'DELETE',
        body: { teamId },
        fallbackMessage: 'Failed to remove team',
      })

      approvedTeams = approvedTeams.filter((team) => team.id !== teamId)
      successMessage = `Removed team ${teamName}.`
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to remove team'
    } finally {
      processingTeamId = null
    }
  }

  function disbandApprovedTeam(teamId: string, teamName: string) {
    pendingActionConfirmation = {
      kind: 'disband_team',
      teamId,
      teamName,
      title: 'Confirm Disband',
      message: `Disband "${teamName}"? Its roster will be ended, but the team, its matches and its stats stay on record.`,
      confirmLabel: 'Disband Team',
    }
    showActionConfirmation = true
  }

  async function executeDisbandApprovedTeam(teamId: string, teamName: string) {
    processingTeamId = teamId
    errorMessage = null
    successMessage = null

    try {
      await adminJsonRequest('/api/admin/teams/manage', {
        method: 'DELETE',
        body: { teamId, disband: true },
        fallbackMessage: 'Failed to disband team',
      })

      approvedTeams = approvedTeams.map((team) =>
        team.id === teamId ? { ...team, status: 'disbanded', roster: [], roster_count: 0 } : team
      )
      if (teamEditForm[teamId]) {
        teamEditForm = {
          ...teamEditForm,
          [teamId]: { ...teamEditForm[teamId], status: 'disbanded' },
        }
      }
      successMessage = `Disbanded team ${teamName}.`
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to disband team'
    } finally {
      processingTeamId = null
    }
  }

  function removeApprovedTeamPlayer(
    teamId: string,
    membershipId: number | null,
    profileId: string,
    riotId: string,
    role: string
  ) {
    const label = role === 'captain' ? `${riotId} (captain)` : riotId
    pendingActionConfirmation = {
      kind: 'remove_player',
      teamId,
      membershipId,
      profileId,
      riotId,
      role,
      title: 'Confirm Player Removal',
      message: `Remove ${label} from this team? This deactivates their membership immediately.`,
      confirmLabel: 'Remove Player',
    }
    showActionConfirmation = true
  }

  async function executeRemoveApprovedTeamPlayer(
    teamId: string,
    membershipId: number | null,
    profileId: string,
    riotId: string
  ) {
    processingTeamId = teamId
    errorMessage = null
    successMessage = null

    try {
      await adminJsonRequest('/api/admin/teams/manage', {
        method: 'PATCH',
        body: { teamId, profileId: profileId || null, membershipId },
        fallbackMessage: 'Failed to remove player',
      })

      approvedTeams = approvedTeams.map((team) => {
        if (team.id !== teamId) return team
        const nextRoster = (team.roster ?? []).filter(
          (player) => player.membership_id !== membershipId
        )
        return {
          ...team,
          roster: nextRoster,
          roster_count: Math.max(0, (team.roster_count ?? 0) - 1),
        }
      })
      successMessage = `Removed ${riotId} from team.`
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to remove player'
    } finally {
      processingTeamId = null
    }
  }

  function cancelActionConfirmation() {
    showActionConfirmation = false
    pendingActionConfirmation = null
  }

  async function confirmActionConfirmation() {
    if (!pendingActionConfirmation) return

    const action = pendingActionConfirmation
    showActionConfirmation = false
    pendingActionConfirmation = null

    if (action.kind === 'remove_team') {
      await executeRemoveApprovedTeam(action.teamId, action.teamName)
      return
    }

    if (action.kind === 'disband_team') {
      await executeDisbandApprovedTeam(action.teamId, action.teamName)
      return
    }

    if (action.kind === 'finalize_match') {
      await executeFinalizeMatch(action)
      return
    }

    if (action.kind === 'cancel_match') {
      await executeCancelMatch(action.matchId)
      return
    }

    if (action.kind === 'save_team') {
      await executeSaveTeamEdits(action.teamId)
      return
    }

    if (action.kind === 'save_match') {
      await executeSaveMatchEdits(action.matchId)
      return
    }

    if (action.kind === 'delete_match') {
      await executeDeleteMatch(action.matchId)
      return
    }

    if (action.kind === 'delete_stream') {
      await executeRemoveMatchStream(action.matchId, action.streamId)
      return
    }

    if (action.kind === 'save_user_display_name') {
      await executeSaveUserDisplayName(action.userId, action.displayName)
      return
    }

    if (action.kind === 'remove_player') {
      await executeRemoveApprovedTeamPlayer(
        action.teamId,
        action.membershipId,
        action.profileId,
        action.riotId
      )
    }
  }
</script>

<svelte:head>
  <!-- Prefix the count so an admin working in another tab sees pending items waiting. -->
  <title>{pendingTotal > 0 ? `(${pendingTotal}) ` : ''}Admin Dashboard</title>
</svelte:head>

<PageContainer>
  <AdminDashboardShell
    {activeTab}
    counts={{
      users: usersLoaded ? users.length : data.tabCounts.users,
      teams: approvedTeams.length,
      matches: matches.length,
      seasons: seasons.length,
      pickems: pickemTab
        ? pickemTab.pickems.filter((p) => p.status !== 'draft').length
        : data.tabCounts.pickems,
      accolades: accoladesAdmin.accolades.length,
      hallOfFame: hallOfFameEntries.length,
      moderation: moderationBadge,
      signups: signupsBadge,
    }}
    {isLoading}
    {errorMessage}
    {successMessage}
    {busyMessage}
    onTabChange={selectTab}
    onRefresh={reloadData}
  >
    {#if !tabComponents[activeTab] || (activeTab === 'pickems' && !pickemTab)}
      <p class="py-8 text-center text-sm" style="color: rgba(255,255,255,0.56);">Loading…</p>
    {/if}

    {#if activeTab === 'users' && tabComponents.users}
      {const AdminUsersTab = $derived(tabComponents.users)}
      <AdminUsersTab
        {users}
        {displayedUsers}
        {usersSearch}
        {userDisplayNameForm}
        onUsersSearchChange={(value) => (usersSearch = value)}
        onUserDisplayNameInput={(userId, value) =>
          (userDisplayNameForm = {
            ...userDisplayNameForm,
            [userId]: value,
          })}
        onRequestRoleChange={requestRoleChange}
        onRequestUserDisplayNameSave={requestUserDisplayNameSave}
      />
    {/if}

    {#if activeTab === 'teams' && tabComponents.teams}
      {const AdminTeamsTab = $derived(tabComponents.teams)}
      <AdminTeamsTab
        {teamsSearch}
        {createTeamName}
        {createTeamTag}
        {isCreatingTeam}
        {displayedApprovedTeams}
        {addPlayerForm}
        {users}
        {teamEditForm}
        {processingTeamId}
        {matchSeasonOptions}
        {adminMatchSeasonId}
        onMatchSeasonChange={pickMatchSeason}
        onTeamsSearchChange={(value) => (teamsSearch = value)}
        onCreateTeamNameChange={(value) => (createTeamName = value)}
        onCreateTeamTagChange={(value) => (createTeamTag = value)}
        onCreateTeamLogoInput={(file, input) => {
          createTeamLogoFile = file
          createTeamLogoInput = input
        }}
        onCreateTeam={createTeam}
        onTeamEditChange={updateTeamEditForm}
        onTeamLogoChange={(teamId, file) =>
          (teamLogoFileById = {
            ...teamLogoFileById,
            [teamId]: file,
          })}
        onSaveTeam={saveTeamEdits}
        onAddPlayerChange={updateAddPlayerForm}
        onAddPlayer={addPlayerToTeam}
        onRemovePlayer={removeApprovedTeamPlayer}
        onRemoveTeam={removeApprovedTeam}
        onDisbandTeam={disbandApprovedTeam}
      />
    {/if}

    {#if activeTab === 'matches' && tabComponents.matches}
      {const AdminMatchesTab = $derived(tabComponents.matches)}
      <AdminMatchesTab
        {approvedTeamOptions}
        {approvedTeams}
        {createMatchTeamAId}
        {createMatchTeamBId}
        {createMatchBestOf}
        {createMatchScheduledAt}
        {createMatchStage}
        {isCreatingMatch}
        {matches}
        {matchSearchQuery}
        {showCompletedAdminMatches}
        {filteredAdminMatches}
        {expandedAdminMatchId}
        {finalizeForm}
        {matchEditForm}
        {streamForm}
        {existingStreamForm}
        {vodForm}
        {matchMapsCache}
        {matchMapsLoading}
        {matchSeasonOptions}
        {adminMatchSeasonId}
        onMatchSeasonChange={pickMatchSeason}
        onCreateMatchTeamAIdChange={(value) => (createMatchTeamAId = value)}
        onCreateMatchTeamBIdChange={(value) => (createMatchTeamBId = value)}
        onCreateMatchBestOfChange={(value) => (createMatchBestOf = value as BestOfValue)}
        onCreateMatchScheduledAtChange={(value) => (createMatchScheduledAt = value)}
        onCreateMatchStageChange={(value) => (createMatchStage = value)}
        onCreateMatch={createMatch}
        onMatchSearchChange={(value) => (matchSearchQuery = value)}
        onShowCompletedChange={(value) => (showCompletedAdminMatches = value)}
        onToggleExpandedMatch={(matchId) =>
          (expandedAdminMatchId = expandedAdminMatchId === matchId ? null : matchId)}
        onUpdateFinalizeForm={updateFinalizeForm}
        onFinalizeMatch={finalizeMatch}
        onCancelMatch={cancelMatch}
        onUpdateMatchEditForm={updateMatchEditForm}
        onSaveMatchEdits={saveMatchEdits}
        onDeleteMatch={deleteMatch}
        onUpdateExistingStreamForm={(streamId, patch) =>
          (existingStreamForm = {
            ...existingStreamForm,
            [streamId]: {
              ...(existingStreamForm[streamId] ?? {}),
              ...patch,
            },
          })}
        onSaveExistingMatchStream={saveExistingMatchStream}
        onRemoveMatchStream={removeMatchStream}
        onUpdateStreamForm={(matchId, patch) =>
          (streamForm = {
            ...streamForm,
            [matchId]: {
              ...(streamForm[matchId] ?? {}),
              ...patch,
            },
          })}
        onAddMatchStream={addMatchStream}
        onSaveVod={saveVod}
        onVodChange={(matchId, value) =>
          (vodForm = {
            ...vodForm,
            [matchId]: value,
          })}
        onFetchMatchMaps={fetchMatchMaps}
        onToggleMapVoided={toggleMapVoided}
      />
    {/if}

    {#if activeTab === 'seasons' && tabComponents.seasons}
      {const AdminSeasonsTab = $derived(tabComponents.seasons)}
      <AdminSeasonsTab
        {seasons}
        {seasonTeams}
        players={profileUsers}
        leaderboardBatches={seasonOptions?.leaderboardBatches ?? []}
        valorantMaps={seasonOptions?.valorantMaps ?? []}
        rankedRotation={seasonOptions?.rankedRotation ?? null}
        optionsLoading={seasonOptionsLoading}
        {createSeasonCode}
        {createSeasonName}
        {createSeasonKind}
        {createSeasonStartsOn}
        {createSeasonEndsOn}
        {createSeasonIsActive}
        {isCreatingSeason}
        {seasonEditForm}
        onCreateSeasonCodeChange={(value) => (createSeasonCode = value)}
        onCreateSeasonNameChange={(value) => (createSeasonName = value)}
        onCreateSeasonKindChange={(value) => (createSeasonKind = value)}
        onCreateSeasonStartsOnChange={(value) => (createSeasonStartsOn = value)}
        onCreateSeasonEndsOnChange={(value) => (createSeasonEndsOn = value)}
        onCreateSeasonIsActiveChange={(value) => (createSeasonIsActive = value)}
        onSeasonEditChange={(seasonId, nextState) =>
          (seasonEditForm = {
            ...seasonEditForm,
            [seasonId]: nextState,
          })}
        onCreateSeason={createSeason}
        onSaveSeason={saveSeason}
        {logoUploadingSeasonId}
        {leaderboardUploadingSeasonId}
        onUploadLeaderboardCsv={uploadSeasonLeaderboardCsv}
        onUploadSeasonLogo={uploadSeasonLogo}
        onRemoveSeasonLogo={removeSeasonLogo}
      />
    {/if}

    {#if activeTab === 'pickems' && tabComponents.pickems && pickemTab}
      {const AdminPickemsTab = $derived(tabComponents.pickems)}
      <AdminPickemsTab
        {seasons}
        {seasonTeams}
        seasonMatches={pickemTab.seasonMatches as SeasonMatchEntry[]}
        pickems={pickemTab.pickems}
        standings={pickemTab.standings}
        swissSeeds={pickemTab.swissSeeds}
        onSavePickem={savePickem}
      />
    {/if}

    {#if activeTab === 'accolades' && tabComponents.accolades}
      {const AdminAccoladesTab = $derived(tabComponents.accolades)}
      <AdminAccoladesTab
        accolades={accoladesAdmin.accolades}
        accoladesLoaded={accoladesAdmin.accoladesLoaded}
        createAccoladeName={accoladesAdmin.createAccoladeName}
        createAccoladeIconKey={accoladesAdmin.createAccoladeIconKey}
        isCreatingAccolade={accoladesAdmin.isCreatingAccolade}
        accoladeAssignProfileId={accoladesAdmin.accoladeAssignProfileId}
        accoladeAssignContext={accoladesAdmin.accoladeAssignContext}
        editingAccoladeId={accoladesAdmin.editingAccoladeId}
        editAccoladeName={accoladesAdmin.editAccoladeName}
        accoladeLogoStatus={accoladesAdmin.accoladeLogoStatus}
        onCreateAccoladeNameChange={(value) => (accoladesAdmin.createAccoladeName = value)}
        onCreateAccoladeIconKeyChange={(value) => (accoladesAdmin.createAccoladeIconKey = value)}
        onCreateAccoladeLogoInput={(file) => (accoladesAdmin.createAccoladeLogoFile = file)}
        onCreateAccolade={accoladesAdmin.createAccolade}
        onEditAccolade={(accolade) => {
          accoladesAdmin.editingAccoladeId = accolade.id
          accoladesAdmin.editAccoladeName = accolade.name
        }}
        onCancelEditAccolade={() => {
          accoladesAdmin.editingAccoladeId = null
          accoladesAdmin.editAccoladeName = ''
        }}
        onEditAccoladeNameChange={(value) => (accoladesAdmin.editAccoladeName = value)}
        onRenameAccolade={accoladesAdmin.renameAccolade}
        onDeleteAccolade={accoladesAdmin.deleteAccolade}
        onUpdateAccoladeLogo={accoladesAdmin.updateAccoladeLogo}
        onAssignProfileChange={(accoladeId, value) =>
          (accoladesAdmin.accoladeAssignProfileId = {
            ...accoladesAdmin.accoladeAssignProfileId,
            [accoladeId]: value,
          })}
        onAssignContextChange={(accoladeId, value) =>
          (accoladesAdmin.accoladeAssignContext = {
            ...accoladesAdmin.accoladeAssignContext,
            [accoladeId]: value,
          })}
        onAssignAccolade={accoladesAdmin.assignAccolade}
        onSetAccoladeIconKey={accoladesAdmin.setAccoladeIconKey}
        onUnassignAccolade={accoladesAdmin.unassignAccolade}
        isSyncingSeasonAccolades={accoladesAdmin.isSyncingSeasonAccolades}
        onSyncSeasonAccolades={accoladesAdmin.syncSeasonAccolades}
      />
    {/if}

    {#if activeTab === 'hall-of-fame' && tabComponents['hall-of-fame']}
      {const AdminHallOfFameTab = $derived(tabComponents['hall-of-fame'])}
      <AdminHallOfFameTab
        entries={hallOfFameEntries}
        entriesLoaded={hallOfFameLoaded}
        editForm={hallOfFameEditForm}
        teamOptions={hofTeamOptions}
        playerOptions={hofPlayerOptions}
        seasonOptions={hofSeasonOptions}
        processingEntryId={processingHallOfFameId}
        onEditFormChange={updateHallOfFameEditForm}
        onSave={saveHallOfFameEntry}
        onDelete={deleteHallOfFameEntry}
        onCreated={loadHallOfFame}
      />
    {/if}

    {#if activeTab === 'moderation' && tabComponents.moderation}
      {const AdminModerationTab = $derived(tabComponents.moderation)}
      <AdminModerationTab
        reports={moderationAdmin.commentReports}
        reportsLoaded={moderationAdmin.commentReportsLoaded}
        statusFilter={moderationAdmin.commentReportStatusFilter}
        processingReportId={moderationAdmin.processingReportId}
        onStatusFilterChange={(value) => {
          moderationAdmin.commentReportStatusFilter = value
          moderationAdmin.loadCommentReports()
          moderationAdmin.loadReviewFlags()
          moderationAdmin.loadBugReports()
        }}
        onResolve={moderationAdmin.resolveReport}
        onDismiss={moderationAdmin.dismissReport}
        onDeleteComment={moderationAdmin.deleteReportedComment}
        onBanUser={moderationAdmin.banFromCommenting}
        onUnbanUser={moderationAdmin.unbanFromCommenting}
        flags={moderationAdmin.reviewFlags}
        flagsLoaded={moderationAdmin.reviewFlagsLoaded}
        processingFlagId={moderationAdmin.processingFlagId}
        onResolveFlag={moderationAdmin.resolveFlag}
        onDismissFlag={moderationAdmin.dismissFlag}
        bugReports={moderationAdmin.bugReports}
        bugReportsLoaded={moderationAdmin.bugReportsLoaded}
        processingBugReportId={moderationAdmin.processingBugReportId}
        onResolveBugReport={moderationAdmin.resolveBugReport}
        onDismissBugReport={moderationAdmin.dismissBugReport}
      />
    {/if}

    {#if activeTab === 'signups' && tabComponents.signups}
      {const AdminSignupsTab = $derived(tabComponents.signups)}
      <AdminSignupsTab
        signups={signupsAdmin.playerSignups}
        signupsLoaded={signupsAdmin.signupsLoaded}
        statusFilter={signupsAdmin.signupStatusFilter}
        editForm={signupsAdmin.signupEditForm}
        processingSignupId={signupsAdmin.processingSignupId}
        onStatusFilterChange={(value) => {
          signupsAdmin.signupStatusFilter = value
          signupsAdmin.loadSignups()
        }}
        onEditChange={signupsAdmin.updateSignupEditForm}
        riotLookupSignupId={signupsAdmin.riotLookupSignupId}
        onFetchRiotRank={signupsAdmin.fetchRiotRank}
        bulkImportRunning={signupsAdmin.bulkImportRunning}
        bulkImportReport={signupsAdmin.bulkImportReport}
        bulkImportProgress={signupsAdmin.bulkImportProgress}
        onBulkImport={signupsAdmin.runSignupBulkImport}
        onStopBulkImport={signupsAdmin.stopSignupBulkImport}
        onDismissBulkReport={() => (signupsAdmin.bulkImportReport = null)}
        onSave={(signupId) => signupsAdmin.saveSignup(signupId)}
        onSetStatus={(signupId, status) => signupsAdmin.saveSignup(signupId, status)}
        onSetAdjustment={signupsAdmin.setSignupAdjustment}
        onSetHighCap={signupsAdmin.setSignupHighCap}
        onDelete={signupsAdmin.deleteSignup}
        onRiotAccountReviewed={refreshPendingCounts}
      />
    {/if}
  </AdminDashboardShell>

  <!-- Role Change Confirmation Modal -->
  {#if showRoleConfirmation && pendingRoleChange}
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div
        class="w-full max-w-md rounded-lg border p-6 text-center"
        style="border-color: rgba(255, 255, 255, 0.45); background: var(--secondary-background);"
      >
        <h3 class="mb-3 text-xl font-bold" style="color: var(--title);">Confirm Role Change</h3>
        <p class="mb-5 text-sm" style="color: var(--text);">
          Are you sure you want to change <strong>{pendingRoleChange.userName}</strong>'s role from
          <span class="rounded bg-white/10 px-2 py-1 text-xs font-semibold">
            {pendingRoleChange.currentRole}
          </span>
          to
          <span class="rounded bg-white/10 px-2 py-1 text-xs font-semibold">
            {pendingRoleChange.newRole}
          </span>?
        </p>
        <div class="flex justify-center gap-3">
          <button
            type="button"
            class="rounded-md border px-4 py-2"
            style="border-color: rgba(255,255,255,0.45); color: var(--text);"
            onclick={cancelRoleChange}
            disabled={isUpdatingRole}
          >
            Cancel
          </button>
          <button
            type="button"
            class="rounded-md px-4 py-2 font-semibold"
            style="background: var(--main); color: var(--main-ink);"
            onclick={confirmRoleChange}
            disabled={isUpdatingRole}
          >
            {isUpdatingRole ? 'Updating...' : 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  {/if}

  <AdminActionConfirmationModal
    open={showActionConfirmation && Boolean(pendingActionConfirmation)}
    title={pendingActionConfirmation?.title ?? ''}
    message={pendingActionConfirmation?.message ?? ''}
    confirmLabel={pendingActionConfirmation?.confirmLabel ?? 'Confirm'}
    onCancel={cancelActionConfirmation}
    onConfirm={confirmActionConfirmation}
  />
</PageContainer>
