import type { MatchStreamRow } from '#lib/server/db-rows.ts'
import type { SeasonExternalLink, SeasonKind, SeasonSectionKey } from '#lib/seasons/profile.ts'
import type { SeasonSchedule } from '#lib/seasons/schedule.ts'
import type { MapPoolMode } from '#lib/seasons/mapPool.ts'
import type { SignupAltCheck } from '#lib/signups/alt-check.ts'
import type { Performance, PerformanceScale } from '#lib/signups/formula.ts'
import type { RosterRole } from '#lib/teams/roles.ts'

/** League performance as the admin signups list receives it. */
export type SignupPerformance = Performance & {
  /** How much the sample is trusted, 0–1, from rounds played. */
  trust: number
  seasons: Array<{ code: string; rounds: number; perf: number }>
}

export type AdminTabId =
  | 'users'
  | 'teams'
  | 'matches'
  | 'seasons'
  | 'pickems'
  | 'accolades'
  | 'hall-of-fame'
  | 'moderation'
  | 'signups'

export type PlayerSignup = {
  id: string
  profile_id: string
  season_id: string | null
  display_name: string | null
  riot_tag: string | null
  discord_handle: string | null
  /** `riotIdNotFound`: Riot has no account by the link's Riot ID (renamed, or a typo). */
  tracker_links: Array<{ label: string; url: string; riotIdNotFound?: boolean }>
  current_rank: string | null
  peak_rank: string | null
  computed_value: number | null
  manual_value_override: number | null
  manual_adjustment: number
  /** Counts toward the Immortal-level limit: true or false by an admin, null by the rule. */
  high_cap_override?: boolean | null
  /** League performance behind the performance score; null without Season 3/4 stats. */
  performance: SignupPerformance | null
  /** The season's performance scale, to recompute the score from edited ranks. */
  scale: PerformanceScale | null
  /** V26 competitive games on the main account; null until checked. */
  v26_comp_games: number | null
  /** The Riot ID that total is from. */
  v26_comp_games_account: string | null
  status: 'pending' | 'approved' | 'rejected'
  admin_notes: string | null
  /** The player's other accounts, reviewed inside this signup. */
  alts?: Array<{ id: string; riotId: string; status: 'pending' | 'approved' | 'rejected' }>
  /** The last comparison with the player's alts; null until one has run. */
  alt_check: SignupAltCheck | null
  created_at: string
  profile: {
    id: string
    name: string
    /** Discord username from the player's login. */
    discord_username: string | null
  }
}

export type SignupEditState = {
  displayName: string
  discordHandle: string
  currentRank: string
  peakRank: string
  manualAdjustment: string
}

export type CommentReport = {
  id: string
  status: 'pending' | 'resolved' | 'dismissed'
  reason: string | null
  created_at: string
  reporter: { id: string; name: string }
  comment: {
    id: string
    body: string
    is_deleted: boolean
    created_at: string
    entity_type: 'match' | 'player' | 'season' | 'article'
    entity_id: string
    /** Season code, when the thread lives on an event page. */
    entity_slug?: string | null
    author: { id: string; name: string; banned_until: string | null }
  } | null
}

export type ReviewFlag = {
  id: string
  status: 'pending' | 'resolved' | 'dismissed'
  reason: string
  created_at: string
  entity_type: 'match' | 'player'
  entity_id: string
  /** Human label for the flagged match or player. */
  entity_label: string
  /** Page the flag points at. */
  entity_link: string
  reporter: { id: string; name: string }
}

export type BugReport = {
  id: string
  status: 'pending' | 'resolved' | 'dismissed'
  description: string
  /** The route the reporter was on, e.g. "/matches/abc". Null if unknown. */
  page_path: string | null
  created_at: string
  reporter: { id: string; name: string }
}

export type BestOfValue = '3' | '5'

export type AdminSelectOption = {
  label: string
  value: string
}

export type TeamQueueEntry = {
  id: string
  name: string
  tag: string | null
  logo_path: string | null
  logo_url?: string | null
  metadata?: {
    initial_roster?: Array<{ riot_id?: string; rank_label?: string }>
    org?: string | null
    about?: string | null
    match_import_names?: string[]
    leaderboard_import_tags?: string[]
  } | null
  approval_status: string
  status?: string | null
  discord_role_id?: string | null
  approval_notes?: string | null
  roster_count?: number
  roster?: Array<{
    membership_id?: number | null
    profile_id: string
    player_name?: string | null
    role: string
    roles: RosterRole[]
    display_name: string | null
  }>
  profiles?: { id?: string; display_name?: string | null }[] | null
  captain_profile?: { display_name?: string | null } | null
}

export type AdminPageDataExtras = {
  teamQueue?: TeamQueueEntry[]
}

export type ApprovedTeamEntry = TeamQueueEntry & {
  name: string
  tag: string | null
  logo_url: string | null
  captain_profile: { display_name: string | null } | null
  roster_count: number
  roster: Array<{
    membership_id?: number | null
    profile_id: string
    role: string
    display_name: string | null
  }>
}

export type AdminUser = {
  id: string
  display_name: string | null
  role: string
  /** Null when the account was only ever recorded by name (no tag known). */
  riot_tag?: string | null
  /** Full Riot ID: the PUUID-backed one when linked, else the primary account name. */
  riot_id?: string | null
  /** A PUUID is linked by import, the identities tab or the login prompt. */
  riot_linked?: boolean
  /**
   * Never logged in: a match identity with no profile. Its id is
   * `IDENTITY_USER_PREFIX + puuid` and only the display name can be edited.
   */
  unclaimed?: boolean
  /**
   * Every other name the player goes by — alt Riot IDs, Discord username and
   * signup handle — so pickers can find them by whichever one an admin types.
   */
  aliases?: string[]
  created_at: string
}

export const IDENTITY_USER_PREFIX = 'identity:'

/** Approved teams across every season, for the Seasons tab's per-season pickers. */
export type SeasonTeamEntry = {
  id: string
  name: string
  tag: string | null
  season_id: string | null
}

/** Matches across every season, for the Seasons tab's playoff pick'em links. */
export type SeasonMatchEntry = {
  id: string
  season_id: string | null
  scheduled_at: string | null
  team_a_id: string | null
  team_b_id: string | null
  team_a: AdminTeamLite | AdminTeamLite[] | null
  team_b: AdminTeamLite | AdminTeamLite[] | null
}

export type AdminSeason = {
  id: string
  code: string
  name: string
  kind?: SeasonKind | null
  starts_on: string | null
  ends_on: string | null
  is_active: boolean | null
  /** Whether /signup registers players for this season. */
  signups_open?: boolean | null
  /** When /team-balance opens to players; null keeps it closed. */
  calculator_opens_at?: string | null
  metadata?: Record<string, unknown> | null
  logo_path?: string | null
  logo_url?: string | null
  /** Season results — surfaced on /events and the Hall of Fame. */
  summary?: string | null
  winner_team_id?: string | null
  runner_up_team_id?: string | null
  third_place_team_id?: string | null
  mvp_profile_id?: string | null
  /** Winning-moment clip shown on the season's Hall of Fame champion card. */
  champion_clip_url?: string | null
  final_leaderboard_batch_id?: string | null
}

export type HallOfFameEntry = {
  id: string
  entry_type: 'record' | 'moment' | 'award'
  title: string
  description: string | null
  stat_value: string | null
  stat_label: string | null
  media_url: string | null
  player_name: string | null
  profile_id: string | null
  team_id: string | null
  season_id: string | null
  match_id?: string | null
  is_published: boolean
  sort_order: number
  created_at: string
}

export type HallOfFameFormState = {
  entryType: 'record' | 'moment' | 'award'
  title: string
  description: string
  statValue: string
  statLabel: string
  mediaUrl: string
  playerName: string
  profileId: string
  teamId: string
  seasonId: string
  isPublished: boolean
  sortOrder: string
}

export type AdminTeamLite = {
  id: string
  name: string
  tag: string | null
  logo_url?: string | null
}

export type AdminMatch = {
  id: string
  status: string | null
  approval_status: string | null
  best_of: number | null
  scheduled_at: string | null
  ended_at: string | null
  metadata:
    | { map_vetoes?: string[] | null; designation?: string | null; out_of_group?: boolean }
    | Record<string, unknown>
    | null
  /** What a player set from the match's Discord thread that staff haven't reviewed. */
  discord_review?: Record<string, unknown> | null
  team_a_id: string
  team_b_id: string
  winner_team_id: string | null
  team_a_score: number | null
  team_b_score: number | null
  team_a: AdminTeamLite | AdminTeamLite[] | null
  team_b: AdminTeamLite | AdminTeamLite[] | null
  streams: MatchStreamRow[]
  vod_url: string | null
  season_id: string | null
  /** Competition section key — see `#lib/stats/sections`. */
  stage: string | null
}

export type TeamEditState = {
  name: string
  tag: string
  status: string
  discordRoleId: string
}

export type MatchEditState = {
  teamAId: string
  teamBId: string
  bestOf: string
  status: string
  scheduledAt: string
  teamAScore: string
  teamBScore: string
  winnerTeamId: string
  mapVetoes: string
  /** Optional label shown above the matchup, e.g. "Grand Finals". */
  designation: string
  /** Section key the match is filed under; '' leaves it unfiled. */
  stage: string
  /** Left out of the calculated standings; its points are entered by hand. */
  outOfGroup: boolean
}

export type MatchStreamFormState = {
  platform: string
  streamUrl: string
  displayName: string
  status: string
  isPrimary: boolean
}

export type SeasonEditState = {
  code: string
  name: string
  kind: SeasonKind
  startsOn: string
  endsOn: string
  isActive: boolean
  signupsOpen: boolean
  /** datetime-local value (viewer's local time); empty keeps the calculator closed. */
  calculatorOpensAt: string
  summary: string
  winnerTeamId: string
  runnerUpTeamId: string
  thirdPlaceTeamId: string
  mvpProfileId: string
  /** Placeholder MVP name, used when no profile is picked. */
  mvpName: string
  /** Winning-moment clip link for the Hall of Fame champion card. */
  championClipUrl: string
  finalLeaderboardBatchId: string
  /** Canonical Valorant map names shown as the season's map pool. */
  mapPool: string[]
  /** 'competitive' follows the ranked rotation; 'custom' is hand-picked. */
  mapPoolMode: MapPoolMode
  /** Pool maps out of rotation: kept on the season, skipped by the veto. */
  mapPoolRetired: string[]
  /** Which event-page sections are shown (all on by default). */
  sections: Record<SeasonSectionKey, boolean>
  /** Outbound links (e.g. off-site rulebook / signup / FAQ). */
  links: SeasonExternalLink[]
  /** Stage dates and week-end day, for the home page's "Week N" / stage label. */
  schedule: SeasonSchedule
}

export type PendingRoleChange = {
  userId: string
  userName: string
  currentRole: string
  newRole: string
}

type ConfirmationFields = {
  title: string
  message: string
  confirmLabel: string
}

export type PendingActionConfirmation =
  | ({ kind: 'remove_team'; teamId: string; teamName: string } & ConfirmationFields)
  | ({ kind: 'disband_team'; teamId: string; teamName: string } & ConfirmationFields)
  | ({
      kind: 'remove_player'
      teamId: string
      membershipId: number | null
      profileId: string
      riotId: string
      role: string
    } & ConfirmationFields)
  | ({
      kind: 'finalize_match'
      matchId: string
      teamAScore: string
      teamBScore: string
      winnerTeamId: string
    } & ConfirmationFields)
  | ({ kind: 'cancel_match'; matchId: string } & ConfirmationFields)
  | ({ kind: 'save_team'; teamId: string } & ConfirmationFields)
  | ({ kind: 'save_match'; matchId: string } & ConfirmationFields)
  | ({ kind: 'delete_match'; matchId: string } & ConfirmationFields)
  | ({ kind: 'delete_stream'; matchId: string; streamId: string } & ConfirmationFields)
  | ({
      kind: 'save_user_display_name'
      userId: string
      userName: string
      displayName: string
    } & ConfirmationFields)
