<script lang="ts">
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import { byLabel } from '#lib/admin/options.ts'
  import { Upload, Plus, X } from '@lucide/svelte'
  import type { AdminSeason, SeasonEditState, SeasonTeamEntry } from '#lib/admin/types.ts'
  import {
    SEASON_SECTION_KEYS,
    SEASON_SECTION_LABELS,
    allSectionsOn,
    type SeasonExternalLink,
    type SeasonKind,
    type SeasonSectionKey,
  } from '#lib/seasons/profile.ts'
  import {
    SEASON_STAGE_KEYS,
    SEASON_STAGE_LABELS,
    WEEKDAY_LABELS,
    resolveSeasonSchedule,
    type SeasonSchedule,
    type SeasonStageKey,
  } from '#lib/seasons/schedule.ts'
  import { seasonMvpName } from '#lib/seasons/mvp.ts'
  import {
    mapKey,
    resolveMapPoolMode,
    resolveRetiredMaps,
    type MapPoolMode,
  } from '#lib/seasons/mapPool.ts'
  import AdminSeasonBackfillCheck from './AdminSeasonBackfillCheck.svelte'
  import { toDatetimeLocal } from '#lib/admin/match-ui.ts'

  /** Calculator state from the saved open time: closed, scheduled, or open. */
  function calculatorStatus(opensAt: string | null | undefined) {
    if (!opensAt) return null
    const at = new Date(opensAt)
    if (!Number.isFinite(at.getTime())) return null
    if (at.getTime() <= Date.now()) return { label: 'Calculator open', open: true }
    const when = at.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    return { label: `Calculator opens ${when}`, open: false }
  }

  const weekdayOptions = WEEKDAY_LABELS.map((label, day) => ({ value: String(day), label }))

  /** Set one date on one stage, leaving the rest of the schedule untouched. */
  function withStageDate(
    schedule: SeasonSchedule,
    key: SeasonStageKey,
    field: 'startsOn' | 'endsOn',
    value: string
  ): SeasonSchedule {
    return {
      ...schedule,
      stages: { ...schedule.stages, [key]: { ...schedule.stages[key], [field]: value || null } },
    }
  }

  const kindOptions = [
    { value: 'rivals', label: 'Rivals' },
    { value: 'external', label: 'External' },
  ]

  interface Props {
    seasons: AdminSeason[]
    /**
     * Approved teams from every season. The dashboard's `approvedTeams` follows
     * the global season picker, so it cannot answer "which teams played in the
     * season on this row" — that is what the per-season pickers here need.
     */
    seasonTeams?: SeasonTeamEntry[]
    /** Candidates for the season MVP picker. */
    players?: Array<{
      id: string
      display_name: string | null
    }>
    /** Leaderboard imports that can be pinned as a season's final standings. */
    leaderboardBatches?: Array<{ id: string; label: string }>
    /** Every Valorant map + art, for the per-season map-pool picker. */
    valorantMaps?: Array<{ displayName: string; listViewIcon: string }>
    /** True until the map list and other picker options arrive. */
    optionsLoading?: boolean
    /** The live ranked rotation, to flag custom-pool maps outside it; null when unknown. */
    rankedRotation?: string[] | null
    createSeasonCode: string
    createSeasonName: string
    createSeasonKind: SeasonKind
    createSeasonStartsOn: string
    createSeasonEndsOn: string
    createSeasonIsActive: boolean
    isCreatingSeason: boolean
    seasonEditForm: Record<string, SeasonEditState>
    onCreateSeasonCodeChange: (value: string) => void
    onCreateSeasonNameChange: (value: string) => void
    onCreateSeasonKindChange: (value: SeasonKind) => void
    onCreateSeasonStartsOnChange: (value: string) => void
    onCreateSeasonEndsOnChange: (value: string) => void
    onCreateSeasonIsActiveChange: (value: boolean) => void
    onSeasonEditChange: (seasonId: string, nextState: SeasonEditState) => void
    onCreateSeason: () => void
    onSaveSeason: (seasonId: string) => void
    /** Season id whose logo is mid-upload, or null. */
    logoUploadingSeasonId?: string | null
    onUploadSeasonLogo: (seasonId: string, file: File) => void
    onRemoveSeasonLogo: (seasonId: string, seasonName: string) => void
    /** Season id whose standings CSV is mid-upload, or null. */
    leaderboardUploadingSeasonId?: string | null
    /** Imports a standings CSV and pins it as this season's snapshot. */
    onUploadLeaderboardCsv: (seasonId: string, file: File) => void
  }

  let {
    seasons,
    seasonTeams = [],
    players = [],
    leaderboardBatches = [],
    valorantMaps = [],
    optionsLoading = false,
    rankedRotation = null,
    createSeasonCode,
    createSeasonName,
    createSeasonKind,
    createSeasonStartsOn,
    createSeasonEndsOn,
    createSeasonIsActive,
    isCreatingSeason,
    seasonEditForm,
    onCreateSeasonCodeChange,
    onCreateSeasonNameChange,
    onCreateSeasonKindChange,
    onCreateSeasonStartsOnChange,
    onCreateSeasonEndsOnChange,
    onCreateSeasonIsActiveChange,
    onSeasonEditChange,
    onCreateSeason,
    onSaveSeason,
    logoUploadingSeasonId = null,
    onUploadSeasonLogo,
    onRemoveSeasonLogo,
    leaderboardUploadingSeasonId = null,
    onUploadLeaderboardCsv,
  }: Props = $props()

  let expandedResultsSeasonId = $state<string | null>(null)

  const teamLabel = (team: { name: string; tag: string | null }) =>
    team.name + (team.tag ? ` (${team.tag})` : '')

  /**
   * Only the teams that played in that season — a champion or seed from another
   * season is never a valid answer. A season with nothing filed against it yet
   * gets an empty picker rather than a borrowed list, because silently offering
   * another season's teams is the bug this scoping exists to prevent.
   */
  function teamsForSeason(seasonId: string) {
    return seasonTeams.filter((t) => t.season_id === seasonId)
  }

  /** Blank option lets an admin clear a previously-set result. */
  function teamPickerOptions(seasonId: string) {
    return [
      { value: '', label: '— None —' },
      ...teamsForSeason(seasonId).map((t) => ({ value: t.id, label: teamLabel(t) })),
    ]
  }

  const playerPickerOptions = $derived([
    { value: '', label: '— None —' },
    ...(players ?? [])
      .map((p) => ({
        value: p.id,
        label: p.display_name ?? 'Player',
      }))
      .sort(byLabel),
  ])

  const leaderboardBatchOptions = $derived([
    { value: '', label: '— Use latest import —' },
    ...(leaderboardBatches ?? []).map((b) => ({ value: b.id, label: b.label })),
  ])

  const mapPoolModeOptions = [
    { value: 'competitive', label: 'Comp map pool' },
    { value: 'custom', label: 'Custom' },
  ]

  /** Add or remove a map from a season's pool, keeping selection order. */
  function toggleMapInPool(pool: string[], mapName: string): string[] {
    return pool.includes(mapName) ? pool.filter((m) => m !== mapName) : [...pool, mapName]
  }

  /** Add or remove a map from the pool; a removed map can't stay retired. */
  function toggleSeasonMap(state: SeasonEditState, mapName: string): SeasonEditState {
    const mapPool = toggleMapInPool(state.mapPool, mapName)
    const mapPoolRetired = (state.mapPoolRetired ?? []).filter((m) => mapPool.includes(m))
    return { ...state, mapPool, mapPoolRetired }
  }

  /** Retire a pool map (the veto skips it) or bring it back. */
  function toggleRetired(state: SeasonEditState, mapName: string): SeasonEditState {
    const retired = state.mapPoolRetired ?? []
    return {
      ...state,
      mapPoolRetired: retired.includes(mapName)
        ? retired.filter((m) => m !== mapName)
        : [...retired, mapName],
    }
  }

  const rotationKeys = $derived(rankedRotation ? new Set(rankedRotation.map(mapKey)) : null)

  /** True when the live rotation is known and doesn't include this map. */
  function notInRanked(mapName: string): boolean {
    return rotationKeys !== null && !rotationKeys.has(mapKey(mapName))
  }

  /** Sections default to all-on for any season saved before this field existed. */
  function sectionsOf(state: SeasonEditState): Record<SeasonSectionKey, boolean> {
    return state.sections ?? allSectionsOn()
  }

  function toggleSection(
    state: SeasonEditState,
    key: SeasonSectionKey,
    on: boolean
  ): Record<SeasonSectionKey, boolean> {
    return { ...sectionsOf(state), [key]: on }
  }

  function updateLink(
    links: SeasonExternalLink[],
    index: number,
    patch: Partial<SeasonExternalLink>
  ): SeasonExternalLink[] {
    return links.map((link, i) => (i === index ? { ...link, ...patch } : link))
  }
</script>

<div class="grid grid-cols-1 gap-4">
  <section class="admin-bordered p-3">
    <div
      class="mb-3 text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Create Season
    </div>
    <div class="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-6">
      <input
        bind:value={createSeasonCode}
        oninput={(e) => onCreateSeasonCodeChange((e.currentTarget as HTMLInputElement).value)}
        class="admin-input"
        placeholder="Code (e.g. S1)"
      />
      <input
        bind:value={createSeasonName}
        oninput={(e) => onCreateSeasonNameChange((e.currentTarget as HTMLInputElement).value)}
        class="admin-input xl:col-span-2"
        placeholder="Season name"
      />
      <CustomSelect
        options={kindOptions}
        value={createSeasonKind}
        compact={true}
        onSelect={(value) => onCreateSeasonKindChange(value === 'external' ? 'external' : 'rivals')}
      />
      <input
        type="date"
        bind:value={createSeasonStartsOn}
        oninput={(e) => onCreateSeasonStartsOnChange((e.currentTarget as HTMLInputElement).value)}
        class="admin-input"
      />
      <input
        type="date"
        bind:value={createSeasonEndsOn}
        oninput={(e) => onCreateSeasonEndsOnChange((e.currentTarget as HTMLInputElement).value)}
        class="admin-input"
      />
    </div>
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
      <label class="inline-flex items-center gap-2 text-sm" style="color: rgba(255,255,255,0.82);">
        <input
          type="checkbox"
          checked={createSeasonIsActive}
          onchange={(e) =>
            onCreateSeasonIsActiveChange((e.currentTarget as HTMLInputElement).checked)}
        />
        Active season
      </label>
      <button
        type="button"
        class="admin-btn admin-btn-go text-sm"
        onclick={onCreateSeason}
        disabled={isCreatingSeason}
      >
        {isCreatingSeason ? 'Creating...' : 'Create Season'}
      </button>
    </div>
  </section>

  <AdminSeasonBackfillCheck />

  <section class="admin-bordered p-3">
    <div
      class="mb-3 text-sm font-semibold tracking-wide uppercase"
      style="color: rgba(255,255,255,0.8);"
    >
      Seasons ({seasons.length})
    </div>

    {#if seasons.length === 0}
      <div class="py-10 text-center text-sm" style="color: rgba(255,255,255,0.72);">
        No seasons found.
      </div>
    {:else}
      <div class="grid grid-cols-1 gap-3">
        {#each seasons as season (season.id)}
          {const state = $derived(
            seasonEditForm[season.id] ?? {
              code: season.code ?? '',
              name: season.name ?? '',
              kind: (season.kind === 'external' ? 'external' : 'rivals') as SeasonKind,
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
              sections: allSectionsOn(),
              links: [],
              schedule: resolveSeasonSchedule(season.metadata as Record<string, unknown> | null),
            }
          )}
          {const isResultsExpanded = $derived(expandedResultsSeasonId === season.id)}
          {const calcStatus = $derived(calculatorStatus(season.calculator_opens_at))}
          <article
            class="rounded-md border p-3"
            style="border-color: rgba(255,255,255,0.10); background: rgba(0,0,0,0.18);"
          >
            <div class="mb-2 flex items-center justify-between gap-2">
              <div class="flex min-w-0 items-center gap-2">
                {#if season.logo_url}
                  <img
                    src={season.logo_url}
                    alt="{season.name} logo"
                    class="h-8 w-8 flex-shrink-0 rounded object-contain"
                    style="background: rgba(255,255,255,0.04);"
                  />
                {:else}
                  <div
                    class="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded text-[9px] font-bold"
                    style="background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.56);"
                  >
                    {season.code?.slice(0, 3).toUpperCase() ?? '—'}
                  </div>
                {/if}
                <div class="truncate font-semibold" style="color: var(--text);">{season.name}</div>
              </div>
              {#if season.is_active}
                <span
                  class="rounded-full px-2 py-1 text-xs font-bold"
                  style="background: rgba(74,222,128,0.18); color: var(--good-text);"
                >
                  Active
                </span>
              {/if}
              {#if season.signups_open}
                <span
                  class="rounded-full px-2 py-1 text-xs font-bold"
                  style="background: rgba(96,165,250,0.18); color: var(--info);"
                >
                  Signups open
                </span>
              {/if}
              {#if calcStatus}
                <span
                  class="rounded-full px-2 py-1 text-xs font-bold"
                  style={calcStatus.open
                    ? 'background: rgba(74,222,128,0.18); color: var(--good-text);'
                    : 'background: rgba(250,204,21,0.16); color: var(--gold);'}
                >
                  {calcStatus.label}
                </span>
              {/if}
            </div>
            <div class="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-5">
              <input
                value={state.code}
                oninput={(e) =>
                  onSeasonEditChange(season.id, {
                    ...state,
                    code: (e.currentTarget as HTMLInputElement).value,
                  })}
                class="admin-input"
              />
              <input
                value={state.name}
                oninput={(e) =>
                  onSeasonEditChange(season.id, {
                    ...state,
                    name: (e.currentTarget as HTMLInputElement).value,
                  })}
                class="admin-input xl:col-span-2"
              />
              <input
                type="date"
                value={state.startsOn}
                oninput={(e) =>
                  onSeasonEditChange(season.id, {
                    ...state,
                    startsOn: (e.currentTarget as HTMLInputElement).value,
                  })}
                class="admin-input"
              />
              <input
                type="date"
                value={state.endsOn}
                oninput={(e) =>
                  onSeasonEditChange(season.id, {
                    ...state,
                    endsOn: (e.currentTarget as HTMLInputElement).value,
                  })}
                class="admin-input"
              />
            </div>

            <!-- Stage schedule: drives the "Week N" / "Play-ins" / "Playoffs"
                 label in the home page hero. -->
            <div class="admin-bordered mt-2 p-2">
              <div class="mb-2 text-xs font-semibold" style="color: rgba(255,255,255,0.82);">
                Stage Schedule
              </div>
              <div class="stage-grid">
                {#each SEASON_STAGE_KEYS as key (key)}
                  <span class="stage-label">{SEASON_STAGE_LABELS[key]}</span>
                  <input
                    type="date"
                    aria-label="{SEASON_STAGE_LABELS[key]} start"
                    value={state.schedule.stages[key].startsOn ?? ''}
                    oninput={(e) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        schedule: withStageDate(
                          state.schedule,
                          key,
                          'startsOn',
                          (e.currentTarget as HTMLInputElement).value
                        ),
                      })}
                    class="admin-input"
                  />
                  <input
                    type="date"
                    aria-label="{SEASON_STAGE_LABELS[key]} end"
                    value={state.schedule.stages[key].endsOn ?? ''}
                    oninput={(e) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        schedule: withStageDate(
                          state.schedule,
                          key,
                          'endsOn',
                          (e.currentTarget as HTMLInputElement).value
                        ),
                      })}
                    class="admin-input"
                  />
                {/each}
                <span class="stage-label">Week ends on</span>
                <div class="stage-weekday">
                  <CustomSelect
                    options={weekdayOptions}
                    value={String(state.schedule.weekEndDay)}
                    compact={true}
                    onSelect={(value) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        schedule: { ...state.schedule, weekEndDay: Number(value) },
                      })}
                  />
                </div>
              </div>
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div class="flex flex-wrap items-center gap-3">
                <label
                  class="inline-flex items-center gap-2 text-sm"
                  style="color: rgba(255,255,255,0.82);"
                >
                  <input
                    type="checkbox"
                    checked={state.isActive}
                    onchange={(e) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        isActive: (e.currentTarget as HTMLInputElement).checked,
                      })}
                  />
                  Active season
                </label>
                <label
                  class="inline-flex items-center gap-2 text-sm"
                  style="color: rgba(255,255,255,0.82);"
                  title="New signups are stored against this season, even while another season is active"
                >
                  <input
                    type="checkbox"
                    checked={state.signupsOpen}
                    onchange={(e) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        signupsOpen: (e.currentTarget as HTMLInputElement).checked,
                      })}
                  />
                  Signups open
                </label>
                <div
                  class="inline-flex flex-wrap items-center gap-2 text-sm"
                  style="color: rgba(255,255,255,0.82);"
                  title="When /team-balance opens to players for this season's signups (your local time). Leave empty to keep it closed; it opens on its own once the time passes. Save to apply."
                >
                  Calculator opens
                  <input
                    type="datetime-local"
                    class="admin-input"
                    style="width: auto;"
                    aria-label="Calculator opens"
                    value={state.calculatorOpensAt}
                    oninput={(e) =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        calculatorOpensAt: (e.currentTarget as HTMLInputElement).value,
                      })}
                  />
                  <button
                    type="button"
                    class="admin-btn text-xs"
                    title="Open it as soon as you save"
                    onclick={() =>
                      onSeasonEditChange(season.id, {
                        ...state,
                        calculatorOpensAt: toDatetimeLocal(new Date().toISOString()),
                      })}
                  >
                    Now
                  </button>
                  {#if state.calculatorOpensAt}
                    <button
                      type="button"
                      class="admin-btn text-xs"
                      title="Close it to players when you save"
                      onclick={() =>
                        onSeasonEditChange(season.id, { ...state, calculatorOpensAt: '' })}
                    >
                      Close
                    </button>
                  {/if}
                </div>
                <label
                  class="inline-flex items-center gap-2 text-sm"
                  style="color: rgba(255,255,255,0.82);"
                >
                  Type
                  <div style="min-width: 130px;">
                    <CustomSelect
                      options={kindOptions}
                      value={state.kind}
                      compact={true}
                      onSelect={(value) =>
                        onSeasonEditChange(season.id, {
                          ...state,
                          kind: value === 'external' ? 'external' : 'rivals',
                        })}
                    />
                  </div>
                </label>
              </div>
              <button
                type="button"
                class="admin-btn admin-btn-info text-sm"
                onclick={() => onSaveSeason(season.id)}
              >
                Save Season
              </button>
            </div>

            <!-- Season results — feeds /events and the Hall of Fame -->
            <div
              class="mt-3 rounded-md border"
              style="border-color: rgba(255,255,255,0.10); background: rgba(255,255,255,0.03);"
            >
              <button
                type="button"
                class="flex w-full items-center gap-2 p-3"
                style="cursor: pointer;"
                onclick={() => (expandedResultsSeasonId = isResultsExpanded ? null : season.id)}
              >
                <span
                  class="inline-block text-xs"
                  style="color: rgba(255,255,255,0.5); transform: rotate({isResultsExpanded
                    ? '90deg'
                    : '0deg'});">▶</span
                >
                <div class="text-left">
                  <div class="text-sm font-semibold" style="color: var(--text);">
                    Season Results
                  </div>
                  <div class="text-xs" style="color: rgba(255,255,255,0.62);">
                    Champion, MVP, and summary shown on the Events page
                    {#if season.winner_team_id}
                      <span style="color: var(--gold);"> · Champion set</span>
                    {/if}
                  </div>
                </div>
              </button>

              {#if isResultsExpanded}
                <div class="px-3 pb-3">
                  <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                      Champion
                      <div class="mt-1">
                        <CustomSelect
                          options={teamPickerOptions(season.id)}
                          value={state.winnerTeamId}
                          compact={true}
                          placeholder="No champion set"
                          onSelect={(value) =>
                            onSeasonEditChange(season.id, { ...state, winnerTeamId: value })}
                        />
                      </div>
                    </label>
                    <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                      Runner-up
                      <div class="mt-1">
                        <CustomSelect
                          options={teamPickerOptions(season.id)}
                          value={state.runnerUpTeamId}
                          compact={true}
                          placeholder="No runner-up set"
                          onSelect={(value) =>
                            onSeasonEditChange(season.id, { ...state, runnerUpTeamId: value })}
                        />
                      </div>
                    </label>
                    <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                      3rd Place
                      <div class="mt-1">
                        <CustomSelect
                          options={teamPickerOptions(season.id)}
                          value={state.thirdPlaceTeamId}
                          compact={true}
                          placeholder="From bracket"
                          onSelect={(value) =>
                            onSeasonEditChange(season.id, { ...state, thirdPlaceTeamId: value })}
                        />
                      </div>
                    </label>
                    <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                      MVP
                      <div class="mt-1">
                        <CustomSelect
                          options={playerPickerOptions}
                          value={state.mvpProfileId}
                          compact={true}
                          placeholder="No MVP set"
                          onSelect={(value) =>
                            onSeasonEditChange(season.id, { ...state, mvpProfileId: value })}
                        />
                      </div>
                      {#if !state.mvpProfileId}
                        <input
                          value={state.mvpName}
                          class="admin-input mt-1"
                          placeholder="Or type a name (not signed up)"
                          oninput={(e) =>
                            onSeasonEditChange(season.id, {
                              ...state,
                              mvpName: (e.currentTarget as HTMLInputElement).value,
                            })}
                        />
                      {/if}
                    </label>
                  </div>

                  <label class="mt-2 block text-xs" style="color: rgba(255,255,255,0.82);">
                    Final Standings Snapshot
                    <div class="mt-1">
                      <CustomSelect
                        options={leaderboardBatchOptions}
                        value={state.finalLeaderboardBatchId}
                        compact={true}
                        placeholder="Use latest leaderboard import"
                        onSelect={(value) =>
                          onSeasonEditChange(season.id, {
                            ...state,
                            finalLeaderboardBatchId: value,
                          })}
                      />
                    </div>
                  </label>

                  <label class="mt-2 block text-xs" style="color: rgba(255,255,255,0.82);">
                    Winning Moment Clip
                    <input
                      type="url"
                      value={state.championClipUrl}
                      class="admin-input mt-1"
                      placeholder="YouTube, Twitch or Streamable link — shown on the Hall of Fame"
                      oninput={(e) =>
                        onSeasonEditChange(season.id, {
                          ...state,
                          championClipUrl: (e.currentTarget as HTMLInputElement).value,
                        })}
                    />
                  </label>

                  <div class="mt-2 flex flex-wrap items-center gap-2">
                    <label
                      class={[
                        'admin-inline-upload',
                        { 'admin-inline-upload-busy': leaderboardUploadingSeasonId === season.id },
                      ]}
                    >
                      <Upload size={13} />
                      <span>
                        {leaderboardUploadingSeasonId === season.id
                          ? 'Importing…'
                          : 'Upload standings CSV'}
                      </span>
                      <input
                        type="file"
                        accept=".csv"
                        class="hidden"
                        disabled={leaderboardUploadingSeasonId === season.id}
                        onchange={(event) => {
                          const input = event.currentTarget as HTMLInputElement
                          const file = input.files?.[0]
                          // Cleared so re-picking the same file fires onchange again.
                          input.value = ''
                          if (file) onUploadLeaderboardCsv(season.id, file)
                        }}
                      />
                    </label>
                    <span class="text-xs" style="color: rgba(255,255,255,0.5);">
                      Imports for {season.name} and selects it above — still needs Save.
                    </span>
                  </div>

                  <div class="admin-bordered mt-2 p-2">
                    <div class="mb-2 text-xs font-semibold" style="color: rgba(255,255,255,0.82);">
                      Season Logo
                    </div>
                    <div class="flex flex-wrap items-center gap-3">
                      {#if season.logo_url}
                        <img
                          src={season.logo_url}
                          alt="{season.name} logo"
                          class="h-12 w-12 rounded object-contain"
                          style="background: rgba(255,255,255,0.04);"
                        />
                      {:else}
                        <div
                          class="flex h-12 w-12 items-center justify-center rounded text-[10px]"
                          style="background: rgba(255,255,255,0.06); color: rgba(255,255,255,0.56);"
                        >
                          None
                        </div>
                      {/if}
                      <input
                        type="file"
                        accept="image/*"
                        class="admin-input flex-1"
                        disabled={logoUploadingSeasonId === season.id}
                        onchange={(e) => {
                          const file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null
                          if (file) onUploadSeasonLogo(season.id, file)
                          ;(e.currentTarget as HTMLInputElement).value = ''
                        }}
                      />
                      {#if season.logo_url}
                        <button
                          type="button"
                          class="admin-btn admin-btn-sm admin-btn-danger"
                          disabled={logoUploadingSeasonId === season.id}
                          onclick={() => onRemoveSeasonLogo(season.id, season.name)}
                        >
                          Remove
                        </button>
                      {/if}
                    </div>
                    {#if logoUploadingSeasonId === season.id}
                      <div class="mt-1 text-[11px]" style="color: rgba(255,255,255,0.5);">
                        Uploading...
                      </div>
                    {/if}
                  </div>

                  <label class="mt-2 block text-xs" style="color: rgba(255,255,255,0.82);">
                    Summary
                    <textarea
                      rows="3"
                      value={state.summary}
                      class="admin-input mt-1 leading-5"
                      placeholder="A short recap shown on the season card and detail page."
                      oninput={(e) =>
                        onSeasonEditChange(season.id, {
                          ...state,
                          summary: (e.currentTarget as HTMLTextAreaElement).value,
                        })}></textarea>
                  </label>

                  <div class="admin-bordered mt-2 p-2">
                    <div
                      class="mb-2 flex items-center gap-2 text-xs font-semibold"
                      style="color: rgba(255,255,255,0.82);"
                    >
                      Map Pool
                      <span style="color: rgba(255,255,255,0.5);">
                        {state.mapPool.length - (state.mapPoolRetired ?? []).length} in veto{#if (state.mapPoolRetired ?? []).length > 0}
                          · {(state.mapPoolRetired ?? []).length} rotated out{/if}
                      </span>
                      <div class="ml-auto w-44">
                        <CustomSelect
                          options={mapPoolModeOptions}
                          value={state.mapPoolMode}
                          compact={true}
                          onSelect={(value) =>
                            onSeasonEditChange(season.id, {
                              ...state,
                              mapPoolMode: (value === 'competitive'
                                ? 'competitive'
                                : 'custom') as MapPoolMode,
                            })}
                        />
                      </div>
                    </div>
                    {#if state.mapPoolMode === 'competitive'}
                      <div class="mb-2 text-xs" style="color: rgba(255,255,255,0.56);">
                        {#if resolveMapPoolMode(season.metadata as Record<string, unknown> | null) !== 'competitive'}
                          Saving replaces this pool with the current ranked rotation. After that,
                          maps entering the rotation are added automatically and maps that rotate
                          out stay.
                        {:else}
                          Follows the ranked rotation: new maps are added automatically (daily, and
                          on save). Maps that rotate out stay in this season's pool but drop out of
                          the veto, and come back if they return to the rotation.
                        {/if}
                      </div>
                      {#if resolveMapPoolMode(season.metadata as Record<string, unknown> | null) === 'competitive'}
                        {#if state.mapPool.length === 0}
                          <div class="text-xs" style="color: rgba(255,255,255,0.5);">
                            No maps yet — the next sync fills them in.
                          </div>
                        {:else}
                          <div class="map-pool-grid">
                            {#each state.mapPool as mapName (mapName)}
                              {const art = $derived(
                                valorantMaps.find((m) => m.displayName === mapName)
                              )}
                              {const retired = $derived(
                                (state.mapPoolRetired ?? []).includes(mapName)
                              )}
                              <div
                                class={[
                                  'map-pool-chip map-pool-chip-on map-pool-chip-static',
                                  { 'map-pool-chip-retired': retired },
                                ]}
                              >
                                {#if art}
                                  <img src={art.listViewIcon} alt="" class="map-pool-art" />
                                {/if}
                                {#if retired}
                                  <span class="map-pool-tag">Rotated out</span>
                                {/if}
                                <span class="map-pool-name">{mapName}</span>
                              </div>
                            {/each}
                          </div>
                        {/if}
                      {/if}
                    {:else if valorantMaps.length === 0}
                      <div class="text-xs" style="color: rgba(255,255,255,0.5);">
                        {optionsLoading
                          ? 'Loading maps…'
                          : 'Map art is unavailable right now — reload to try again.'}
                      </div>
                    {:else}
                      <div class="mb-2 text-xs" style="color: rgba(255,255,255,0.56);">
                        Pick the season's maps. Retire a map that has left the season's rotation: it
                        stays in the pool as played this season, but the veto skips it.
                        {#if rankedRotation}
                          “Not in ranked” marks maps outside the current ranked rotation.
                        {/if}
                      </div>
                      <div class="map-pool-grid">
                        {#each valorantMaps as map (map.displayName)}
                          {const selected = $derived(state.mapPool.includes(map.displayName))}
                          {const retired = $derived(
                            selected && (state.mapPoolRetired ?? []).includes(map.displayName)
                          )}
                          <div class="map-pool-cell">
                            <button
                              type="button"
                              class={[
                                'map-pool-chip',
                                { 'map-pool-chip-on': selected, 'map-pool-chip-retired': retired },
                              ]}
                              aria-pressed={selected}
                              onclick={() =>
                                onSeasonEditChange(
                                  season.id,
                                  toggleSeasonMap(state, map.displayName)
                                )}
                            >
                              <img src={map.listViewIcon} alt="" class="map-pool-art" />
                              {#if retired}
                                <span class="map-pool-tag">Rotated out</span>
                              {:else if notInRanked(map.displayName)}
                                <span class="map-pool-tag map-pool-tag-muted">Not in ranked</span>
                              {/if}
                              <span class="map-pool-name">{map.displayName}</span>
                            </button>
                            {#if selected}
                              <button
                                type="button"
                                class="map-pool-retire"
                                aria-pressed={retired}
                                title={retired
                                  ? 'Put this map back in the veto'
                                  : 'Keep this map in the season pool but skip it in the veto'}
                                onclick={() =>
                                  onSeasonEditChange(
                                    season.id,
                                    toggleRetired(state, map.displayName)
                                  )}
                              >
                                {retired ? 'Restore' : 'Retire'}
                              </button>
                            {/if}
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>

                  <!-- Event page profile: which sections show + outbound links.
                       Most useful for external events that host their rulebook /
                       signup / FAQ elsewhere and don't run a full bracket. -->
                  <div class="admin-bordered mt-2 p-2">
                    <div class="mb-2 text-xs font-semibold" style="color: rgba(255,255,255,0.82);">
                      Event Page Sections
                    </div>
                    <div class="flex flex-wrap gap-x-4 gap-y-2">
                      {#each SEASON_SECTION_KEYS as key (key)}
                        <label
                          class="inline-flex items-center gap-2 text-xs"
                          style="color: rgba(255,255,255,0.82);"
                        >
                          <input
                            type="checkbox"
                            checked={sectionsOf(state)[key]}
                            onchange={(e) =>
                              onSeasonEditChange(season.id, {
                                ...state,
                                sections: toggleSection(
                                  state,
                                  key,
                                  (e.currentTarget as HTMLInputElement).checked
                                ),
                              })}
                          />
                          {SEASON_SECTION_LABELS[key]}
                        </label>
                      {/each}
                    </div>

                    <div
                      class="mt-3 mb-2 flex items-center gap-2 text-xs font-semibold"
                      style="color: rgba(255,255,255,0.82);"
                    >
                      External Links
                      <span style="color: rgba(255,255,255,0.5);">
                        Rulebook / signup / FAQ hosted elsewhere
                      </span>
                    </div>
                    <div class="flex flex-col gap-2">
                      {#each state.links ?? [] as link, i (i)}
                        <div class="flex flex-wrap items-center gap-2">
                          <input
                            value={link.label}
                            class="admin-input"
                            style="max-width: 160px;"
                            placeholder="Label (e.g. Rulebook)"
                            oninput={(e) =>
                              onSeasonEditChange(season.id, {
                                ...state,
                                links: updateLink(state.links, i, {
                                  label: (e.currentTarget as HTMLInputElement).value,
                                }),
                              })}
                          />
                          <input
                            value={link.url}
                            class="admin-input flex-1"
                            style="min-width: 200px;"
                            placeholder="https://…"
                            oninput={(e) =>
                              onSeasonEditChange(season.id, {
                                ...state,
                                links: updateLink(state.links, i, {
                                  url: (e.currentTarget as HTMLInputElement).value,
                                }),
                              })}
                          />
                          <button
                            type="button"
                            class="admin-btn admin-btn-sm admin-btn-danger"
                            aria-label="Remove link"
                            onclick={() =>
                              onSeasonEditChange(season.id, {
                                ...state,
                                links: state.links.filter((_, idx) => idx !== i),
                              })}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      {/each}
                      <div>
                        <button
                          type="button"
                          class="admin-btn admin-btn-sm admin-btn-neutral inline-flex items-center gap-1"
                          onclick={() =>
                            onSeasonEditChange(season.id, {
                              ...state,
                              links: [...(state.links ?? []), { label: '', url: '' }],
                            })}
                        >
                          <Plus size={13} /> Add link
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="mt-2 flex justify-end">
                    <button
                      type="button"
                      class="admin-btn admin-btn-sm admin-btn-info"
                      onclick={() => onSaveSeason(season.id)}
                    >
                      Save Results
                    </button>
                  </div>
                </div>
              {/if}
            </div>
          </article>
        {/each}
      </div>
    {/if}
  </section>
</div>

<style src="./AdminSeasonsTab.css"></style>
