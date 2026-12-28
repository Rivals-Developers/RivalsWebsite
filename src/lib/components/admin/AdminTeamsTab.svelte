<script lang="ts">
  import CustomSelect from '#lib/components/CustomSelect.svelte'
  import TeamDiscordRoster from './TeamDiscordRoster.svelte'
  import { resolve } from '$app/paths'

  import { teamStatusOptions } from '#lib/admin/options.ts'
  import { normalizeSearchValue, profileLabel } from '#lib/admin/ui.ts'
  import { IDENTITY_USER_PREFIX, type AdminUser } from '#lib/admin/types.ts'
  import { notableRoles, ROLE_LABEL, toggleRole, type RosterRole } from '#lib/teams/roles.ts'

  interface TeamRecord {
    id: string
    name: string
    tag?: string | null
    logo_url?: string | null
    status?: string | null
    discord_role_id?: string | null
    roster_count?: number
    captain_profile?: unknown
    roster?: Array<{
      membership_id?: number | null
      profile_id: string
      player_name?: string | null
      display_name?: string | null
      role: string
      roles: RosterRole[]
    }>
  }

  interface AddState {
    playerName: string
    roles: RosterRole[]
    profileId: string | null
  }

  interface EditState {
    name: string
    tag: string
    status: string
    discordRoleId: string
  }

  interface Props {
    teamsSearch: string
    createTeamName: string
    createTeamTag: string
    isCreatingTeam: boolean
    displayedApprovedTeams: TeamRecord[]
    addPlayerForm: Record<string, AddState>
    /** Every known player, for the Add Player suggestions. */
    users: AdminUser[]
    teamEditForm: Record<string, EditState>
    processingTeamId: string | null
    matchSeasonOptions: Array<{ value: string; label: string }>
    adminMatchSeasonId: string
    onMatchSeasonChange: (value: string) => void
    onTeamsSearchChange: (value: string) => void
    onCreateTeamNameChange: (value: string) => void
    onCreateTeamTagChange: (value: string) => void
    onCreateTeamLogoInput: (file: File | null, input: HTMLInputElement | null) => void
    onCreateTeam: () => void
    onTeamEditChange: (teamId: string, patch: Record<string, string>) => void
    onTeamLogoChange: (teamId: string, file: File | null) => void
    onSaveTeam: (teamId: string, teamName: string) => void
    onAddPlayerChange: (teamId: string, patch: Partial<AddState>) => void
    onAddPlayer: (teamId: string) => void
    onRemovePlayer: (
      teamId: string,
      membershipId: number | null,
      profileId: string,
      riotId: string,
      role: string
    ) => void
    onRemoveTeam: (teamId: string, teamName: string) => void
    onDisbandTeam: (teamId: string, teamName: string) => void
  }

  let {
    teamsSearch,
    createTeamName,
    createTeamTag,
    isCreatingTeam,
    displayedApprovedTeams,
    addPlayerForm,
    users,
    teamEditForm,
    processingTeamId,
    matchSeasonOptions,
    adminMatchSeasonId,
    onMatchSeasonChange,
    onTeamsSearchChange,
    onCreateTeamNameChange,
    onCreateTeamTagChange,
    onCreateTeamLogoInput,
    onCreateTeam,
    onTeamEditChange,
    onTeamLogoChange,
    onSaveTeam,
    onAddPlayerChange,
    onAddPlayer,
    onRemovePlayer,
    onRemoveTeam,
    onDisbandTeam,
  }: Props = $props()

  const ADDABLE_ROLES: RosterRole[] = ['player', 'captain', 'substitute', 'coach']

  let createTeamLogoInput: HTMLInputElement | null = null

  /** The team whose Add Player box has focus, so only its suggestions show. */
  let suggestTeamId = $state<string | null>(null)

  type Suggestion = { user: AdminUser; label: string; matched: string | null }

  /**
   * Players matching what was typed against any name they go by — display
   * name, every Riot ID (alts included), Discord — so "toaster" finds
   * ToasterDeus#NA1. Names starting with the query rank first.
   */
  function suggestionsFor(query: string): Suggestion[] {
    const q = normalizeSearchValue(query)
    if (q.length < 2) return []
    const ranked: Array<Suggestion & { rank: number }> = []
    for (const user of users) {
      const names = [user.display_name, user.riot_id, ...(user.aliases ?? [])]
        .map((n) => n?.trim())
        .filter((n): n is string => Boolean(n))
      const hit =
        names.find((n) => n.toLowerCase().startsWith(q)) ??
        names.find((n) => n.toLowerCase().includes(q))
      if (!hit) continue
      const label = user.display_name || user.riot_id || 'Player'
      ranked.push({
        user,
        label,
        matched: hit === label || hit === user.riot_id ? null : hit,
        rank: hit.toLowerCase().startsWith(q) ? 0 : 1,
      })
    }
    return ranked.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label)).slice(0, 8)
  }

  function pickSuggestion(teamId: string, user: AdminUser) {
    // A never-logged-in player has no profile; their full Riot ID resolves to
    // the PUUID server-side instead.
    const profileId = user.id.startsWith(IDENTITY_USER_PREFIX) ? null : user.id
    onAddPlayerChange(teamId, {
      playerName: user.riot_id || user.display_name || '',
      profileId,
    })
    suggestTeamId = null
  }

  /**
   * New teams land in whichever season is being viewed, so the form says which
   * one that is rather than leaving it implicit.
   */
  const selectedSeason = $derived(
    matchSeasonOptions.find((option) => option.value === adminMatchSeasonId)
  )
  const targetSeasonLabel = $derived(
    !adminMatchSeasonId
      ? 'the active season'
      : adminMatchSeasonId === '__none__'
        ? 'no season'
        : (selectedSeason?.label ?? 'the selected season')
  )
  const targetSeasonIsPast = $derived(
    Boolean(adminMatchSeasonId) &&
      adminMatchSeasonId !== '__none__' &&
      !(selectedSeason?.label ?? '').includes('Active')
  )
</script>

<div class="mb-3 flex flex-col gap-2 md:flex-row md:items-center">
  <div class="md:max-w-xs">
    <CustomSelect
      options={matchSeasonOptions}
      value={adminMatchSeasonId}
      compact={true}
      placeholder="Filter by season"
      onSelect={onMatchSeasonChange}
    />
  </div>
  <input
    bind:value={teamsSearch}
    placeholder="Search teams by name, tag, captain"
    class="admin-input"
    oninput={(e) => onTeamsSearchChange((e.currentTarget as HTMLInputElement).value)}
  />
</div>

<div class="admin-bordered mb-6 p-3">
  <h3
    class="mb-1 text-sm font-semibold tracking-wide uppercase"
    style="color: rgba(255,255,255,0.8);"
  >
    Create Team
  </h3>
  <p class="mb-3 text-xs" style="color: rgba(255,255,255,0.55);">
    Filed under <strong
      style="color: {targetSeasonIsPast ? 'var(--gold)' : 'rgba(255,255,255,0.8)'};"
      >{targetSeasonLabel}</strong
    >{#if targetSeasonIsPast}
      — backfilling a past season.{/if}
  </p>

  <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
    <label class="flex flex-col gap-1 text-sm" style="color: var(--text);">
      Team Name
      <input
        bind:value={createTeamName}
        required
        minlength="2"
        maxlength="48"
        class="admin-input"
        placeholder="Team name"
        oninput={(e) => onCreateTeamNameChange((e.currentTarget as HTMLInputElement).value)}
      />
    </label>
    <label class="flex flex-col gap-1 text-sm" style="color: var(--text);">
      Tag
      <input
        bind:value={createTeamTag}
        required
        maxlength="4"
        minlength="2"
        class="admin-input"
        placeholder="TCR"
        oninput={(e) => onCreateTeamTagChange((e.currentTarget as HTMLInputElement).value)}
      />
    </label>
    <label class="flex flex-col gap-1 text-sm" style="color: var(--text);">
      Logo
      <input
        bind:this={createTeamLogoInput}
        type="file"
        accept="image/*"
        required
        class="admin-file"
        oninput={(e) =>
          onCreateTeamLogoInput(
            (e.currentTarget as HTMLInputElement).files?.[0] ?? null,
            createTeamLogoInput
          )}
      />
    </label>
  </div>

  <div class="mt-3 flex justify-end">
    <button
      type="button"
      class="admin-btn admin-btn-sm admin-btn-go"
      onclick={onCreateTeam}
      disabled={isCreatingTeam}
    >
      {isCreatingTeam ? 'Creating...' : 'Create Team'}
    </button>
  </div>
</div>

<div class="admin-bordered p-3">
  <h3
    class="mb-3 text-sm font-semibold tracking-wide uppercase"
    style="color: rgba(255,255,255,0.8);"
  >
    Approved Teams ({displayedApprovedTeams.length})
  </h3>
  {#if displayedApprovedTeams.length === 0}
    <div class="py-6 text-center text-sm" style="color: rgba(255,255,255,0.72);">
      No approved teams yet.
    </div>
  {:else}
    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
      {#each displayedApprovedTeams as team (team.id)}
        {const addState = $derived(
          addPlayerForm[team.id] ?? {
            playerName: '',
            roles: ['player'] as RosterRole[],
            profileId: null,
          }
        )}
        {const suggestions = $derived(
          suggestTeamId === team.id && !addState.profileId
            ? suggestionsFor(addState.playerName)
            : []
        )}
        {const editState = $derived(
          teamEditForm[team.id] ?? {
            name: team.name,
            tag: team.tag ?? '',
            status: 'active',
            discordRoleId: team.discord_role_id ?? '',
          }
        )}
        <article id="admin-team-{team.id}" class="admin-card scroll-mt-24 p-3">
          <div class="mb-2 flex items-center gap-3">
            {#if team.logo_url}
              <img src={team.logo_url} alt="Team logo" class="h-10 w-10 rounded object-contain" />
            {:else}
              <div class="flex h-10 w-10 items-center justify-center rounded bg-white/10 text-xs">
                N/A
              </div>
            {/if}
            <div class="min-w-0">
              <div class="truncate text-sm font-semibold" style="color: var(--text);">
                {team.name}
                {#if team.tag}
                  <span class="opacity-80"> [{team.tag}]</span>
                {/if}
              </div>
              <div class="text-xs" style="color: rgba(255,255,255,0.72);">
                Roster: {team.roster_count ?? 0}
              </div>
            </div>
          </div>

          <div class="space-y-1 text-xs" style="color: rgba(255,255,255,0.8);">
            <div>Captain: {profileLabel(team.captain_profile)}</div>
          </div>

          <div class="admin-bordered mt-3 p-3">
            <div
              class="mb-2 text-[11px] font-semibold tracking-wide uppercase"
              style="color: rgba(255,255,255,0.7);"
            >
              Team Details
            </div>
            <div class="grid grid-cols-1 gap-2 md:grid-cols-2">
              <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                Name
                <input
                  value={editState.name}
                  class="admin-input mt-1"
                  oninput={(e) =>
                    onTeamEditChange(team.id, {
                      name: (e.currentTarget as HTMLInputElement).value,
                    })}
                />
              </label>
              <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                Tag
                <input
                  value={editState.tag}
                  class="admin-input mt-1"
                  oninput={(e) =>
                    onTeamEditChange(team.id, {
                      tag: (e.currentTarget as HTMLInputElement).value,
                    })}
                />
              </label>
              <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                Status
                <div class="mt-1">
                  <CustomSelect
                    options={teamStatusOptions}
                    value={editState.status}
                    compact={true}
                    placeholder="Status"
                    onSelect={(value) => onTeamEditChange(team.id, { status: value })}
                  />
                </div>
              </label>
              <label class="text-xs" style="color: rgba(255,255,255,0.82);">
                Discord role ID
                <input
                  value={editState.discordRoleId}
                  class="admin-input mt-1"
                  inputmode="numeric"
                  autocomplete="off"
                  placeholder="Not set"
                  oninput={(e) =>
                    onTeamEditChange(team.id, {
                      discordRoleId: (e.currentTarget as HTMLInputElement).value,
                    })}
                />
                <span class="mt-1 block text-[10px]" style="color: rgba(255,255,255,0.45);">
                  Pinged in the team's match and scrim threads. In Discord, right-click the role and
                  choose Copy Role ID (needs Developer Mode).
                </span>
              </label>
              <label class="text-xs md:col-span-2" style="color: rgba(255,255,255,0.82);">
                Replace Logo
                <input
                  type="file"
                  accept="image/*"
                  class="admin-file mt-1"
                  oninput={(e) =>
                    onTeamLogoChange(
                      team.id,
                      (e.currentTarget as HTMLInputElement).files?.[0] ?? null
                    )}
                />
              </label>
            </div>
            <div class="mt-2 flex justify-end">
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-info"
                disabled={processingTeamId === team.id}
                onclick={() => onSaveTeam(team.id, team.name)}
              >
                {processingTeamId === team.id ? 'Saving...' : 'Save Team'}
              </button>
            </div>
          </div>

          {#if (team.roster ?? []).length > 0}
            <div class="admin-bordered mt-3 p-2">
              <div
                class="mb-2 flex items-center gap-2 text-[11px] font-semibold tracking-wide uppercase"
                style="color: rgba(255,255,255,0.7);"
              >
                <span>Team Players</span>
              </div>
              <div class="flex flex-col gap-1">
                {#each team.roster ?? [] as player (player.membership_id ?? `${team.id}-${player.profile_id}`)}
                  <div
                    class="flex flex-wrap items-center justify-between gap-2 rounded px-2 py-1.5"
                    style="background: rgba(255,255,255,0.05);"
                  >
                    <div class="min-w-0 flex-1 text-xs" style="color: var(--text);">
                      <span class="font-semibold"
                        >{player.display_name ?? player.player_name ?? 'User'}</span
                      >
                      <span class="opacity-75"> - {profileLabel(player)}</span>
                      {#if notableRoles(player.roles)}
                        <span
                          class="ml-2 inline-block rounded-full px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap uppercase"
                          style={player.role === 'captain'
                            ? 'background: rgba(250,204,21,0.2); color: var(--gold-text);'
                            : 'background: rgba(255,255,255,0.1); color: rgba(255,255,255,0.75);'}
                        >
                          {notableRoles(player.roles)}
                        </span>
                      {/if}
                    </div>
                    <div class="flex flex-shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        class="admin-btn admin-btn-sm admin-btn-danger"
                        disabled={processingTeamId === team.id}
                        onclick={() =>
                          onRemovePlayer(
                            team.id,
                            player.membership_id ?? null,
                            player.profile_id,
                            player.display_name ?? player.player_name ?? 'User',
                            player.role
                          )}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {/if}

          <div class="admin-bordered mt-3 p-2">
            <div
              class="mb-2 text-[11px] font-semibold tracking-wide uppercase"
              style="color: rgba(255,255,255,0.7);"
            >
              Add Player
            </div>

            <div class="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <div class="relative md:col-span-2">
                <input
                  value={addState.playerName}
                  class="admin-input"
                  placeholder="Search any name they use, or a full Riot ID (name#tag)"
                  autocomplete="off"
                  onfocus={() => (suggestTeamId = team.id)}
                  onblur={() => {
                    if (suggestTeamId === team.id) suggestTeamId = null
                  }}
                  onkeydown={(e) => {
                    if (e.key === 'Escape') suggestTeamId = null
                    if (e.key === 'Enter' && suggestions.length > 0) {
                      e.preventDefault()
                      pickSuggestion(team.id, suggestions[0].user)
                    }
                  }}
                  oninput={(e) => {
                    suggestTeamId = team.id
                    // Editing the name drops a picked player, so the typed text is used again.
                    onAddPlayerChange(team.id, {
                      playerName: (e.currentTarget as HTMLInputElement).value,
                      profileId: null,
                    })
                  }}
                />
                {#if suggestions.length > 0}
                  <ul
                    class="absolute top-full right-0 left-0 z-20 mt-1 max-h-64 overflow-y-auto rounded border border-white/15 py-1 shadow-lg"
                    style="background: #14161c;"
                  >
                    {#each suggestions as suggestion (suggestion.user.id)}
                      <li>
                        <button
                          type="button"
                          class="flex w-full flex-col px-2 py-1.5 text-left text-xs hover:bg-white/10"
                          onmousedown={(e) => {
                            // Before the input's blur closes the list.
                            e.preventDefault()
                            pickSuggestion(team.id, suggestion.user)
                          }}
                        >
                          <span style="color: var(--text);">
                            <span class="font-semibold">{suggestion.label}</span>
                            {#if suggestion.user.riot_id && suggestion.user.riot_id !== suggestion.label}
                              <span class="opacity-70"> · {suggestion.user.riot_id}</span>
                            {/if}
                            {#if suggestion.user.unclaimed}
                              <span class="opacity-50"> (never logged in)</span>
                            {/if}
                          </span>
                          {#if suggestion.matched}
                            <span style="color: rgba(255,255,255,0.5);">
                              also known as {suggestion.matched}
                            </span>
                          {/if}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
                {#if addState.profileId}
                  <p class="mt-1 text-[10px]" style="color: var(--good-text);">
                    Linked to an existing player.
                  </p>
                {/if}
                <p class="mt-1 text-[10px]" style="color: rgba(255,255,255,0.45);">
                  Enter the full Riot ID (name#tag) so the slot links to the player's account —
                  that's what lets their match stats and sub status be detected automatically.
                </p>
              </div>
              <div>
                <div class="flex flex-wrap gap-1.5" role="group" aria-label="Roles">
                  {#each ADDABLE_ROLES as role (role)}
                    {const selected = $derived(addState.roles.includes(role))}
                    <button
                      type="button"
                      class="admin-btn admin-btn-sm {selected ? 'admin-btn-info' : ''}"
                      aria-pressed={selected}
                      onclick={() =>
                        onAddPlayerChange(team.id, { roles: toggleRole(addState.roles, role) })}
                    >
                      {ROLE_LABEL[role]}
                    </button>
                  {/each}
                </div>
                <p class="mt-1 text-[10px]" style="color: rgba(255,255,255,0.45);">
                  Coach can be added to any other role.
                </p>
              </div>
            </div>

            <div class="mt-2 flex justify-end">
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-go"
                onclick={() => onAddPlayer(team.id)}
              >
                Add
              </button>
            </div>
          </div>

          <TeamDiscordRoster
            teamId={team.id}
            rosterKey={(team.roster ?? [])
              .map((p) => `${p.membership_id ?? p.profile_id}:${p.roles.join('+')}`)
              .join(',')}
          />

          <div class="mt-3 flex flex-wrap justify-end gap-2">
            {#if team.status !== 'disbanded'}
              <button
                type="button"
                class="admin-btn admin-btn-sm admin-btn-warn"
                disabled={processingTeamId === team.id}
                onclick={() => onDisbandTeam(team.id, team.name)}
              >
                Disband Team
              </button>
            {/if}
            <button
              type="button"
              class="admin-btn admin-btn-sm admin-btn-danger"
              disabled={processingTeamId === team.id}
              onclick={() => onRemoveTeam(team.id, team.name)}
            >
              Remove Team
            </button>
            <a href={resolve(`teams/${team.id}`)} class="admin-btn admin-btn-sm admin-btn-info">
              Open Team Page
            </a>
          </div>
        </article>
      {/each}
    </div>
  {/if}
</div>
