import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { isDryRun } from '#lib/server/discord/config.ts'
import { seasonTakesTeamPosts } from '#lib/server/discord/season-open.ts'
import { isRoleId } from '#lib/server/discord/team-pings.ts'
import {
  addMemberRole,
  DiscordApiError,
  discordConfig,
  getBotUserId,
  getGuildMember,
  listRoles,
  removeMemberRole,
  type DiscordConfig,
} from '#lib/server/discord-events/api.ts'
import { fetchAllRows, fetchAllRowsByKey } from '#lib/server/supabase/fetch-all.ts'
import {
  botProblem,
  pairKey,
  planRoles,
  type Guild,
  type PlannedTeam,
  type RolePair,
  type RolePlan,
  type RoleRecord,
  type RoleTeam,
} from './plan'

/*
 * Keeps team roles in Discord in step with the live rosters, a few changes a
 * minute. Every role it gives is recorded in `discord_team_roles`, and only
 * recorded roles are ever taken away. Admins turn it on at /admin/discord-roles.
 */

/** Changes per run; the rest wait a minute, which keeps within Discord's rate limits. */
const MAX_CHANGES = 25
const MAX_RECHECKS = 5
/** Stop starting new calls after this long: the scheduled request gives up at 30 seconds. */
const BUDGET_MS = 15_000

const UNKNOWN_MEMBER = 'Not in the Discord server.'

export type RoleSyncReport = {
  configured: boolean
  enabled: boolean
  added: number
  removed: number
  held: number
  errors: string[]
}

function must<T>(result: { data: T; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`Failed to load ${what}: ${result.error.message}`)
  return result.data
}

async function isEnabled(): Promise<boolean> {
  const row = must(
    await supabaseAdmin.from('discord_role_sync').select('enabled').eq('id', true).maybeSingle(),
    'the role sync switch'
  )
  return row?.enabled === true
}

/** Approved teams in the active and upcoming seasons, with their live rosters. */
async function loadTeams(): Promise<RoleTeam[]> {
  const seasons = must(
    await supabaseAdmin.from('seasons').select('id, is_active, signups_open, starts_on'),
    'seasons'
  )
  const open = (seasons ?? []).filter((s) => seasonTakesTeamPosts(s)).map((s) => s.id as string)
  if (open.length === 0) return []

  const teams = (must(
    await supabaseAdmin
      .from('teams')
      .select('id, name, season_id, discord_role_id')
      .in('season_id', open)
      .eq('approval_status', 'approved')
      .eq('status', 'active')
      .order('name'),
    'teams'
  ) ?? []) as Array<{
    id: string
    name: string
    season_id: string
    discord_role_id: string | null
  }>
  const members = await fetchAllRowsByKey<{
    id: number
    team_id: string
    profile_id: string | null
    player_name: string | null
  }>(() =>
    supabaseAdmin
      .from('team_memberships')
      .select('id, team_id, profile_id, player_name')
      .in(
        'team_id',
        teams.map((t) => t.id)
      )
      .eq('is_active', true)
      .is('left_at', null)
  )
  const profileIds = [...new Set(members.flatMap((m) => m.profile_id ?? []))]
  const profiles = must(
    await supabaseAdmin
      .from('profiles')
      .select('id, display_name, discord_id')
      .in('id', profileIds),
    'profiles'
  )
  const profileOf = new Map((profiles ?? []).map((p) => [p.id as string, p]))

  return teams.map((team) => ({
    id: team.id,
    name: team.name,
    seasonId: team.season_id,
    roleId: isRoleId(team.discord_role_id) ? team.discord_role_id : null,
    members: members
      .filter((m) => m.team_id === team.id)
      .map((m) => {
        const profile = m.profile_id ? profileOf.get(m.profile_id) : undefined
        const discordId = profile?.discord_id as string | null | undefined
        return {
          name: (profile?.display_name as string | null) || m.player_name || 'Unknown player',
          // Discord user and role ids have the same form.
          discordId: isRoleId(discordId) ? discordId : null,
        }
      }),
  }))
}

const loadRecords = () =>
  fetchAllRows<RoleRecord>(() =>
    supabaseAdmin
      .from('discord_team_roles')
      .select('discord_id, role_id, granted, error, checked_at, removal_approved_at')
      .order('discord_id')
      .order('role_id')
  )

async function loadGuild(config: DiscordConfig): Promise<Guild> {
  const botId = await getBotUserId(config)
  const [roles, bot] = await Promise.all([
    listRoles(config),
    botId ? getGuildMember(config, botId) : null,
  ])
  if (!bot) throw new Error('The bot is not in the Discord server.')
  return { id: config.guildId, roles, botRoleIds: bot.roles }
}

/** The bot's credentials, or null where it must leave Discord alone. */
const liveConfig = () => (isDryRun() ? null : discordConfig())

async function saveRecord(pair: RolePair, granted: boolean, error: string | null): Promise<void> {
  const { error: dbError } = await supabaseAdmin.from('discord_team_roles').upsert(
    {
      discord_id: pair.discordId,
      role_id: pair.roleId,
      granted,
      error,
      checked_at: new Date().toISOString(),
    },
    { onConflict: 'discord_id,role_id' }
  )
  if (dbError) throw new Error(`Failed to record a team role: ${dbError.message}`)
}

async function deleteRecord(pair: RolePair): Promise<void> {
  const { error } = await supabaseAdmin
    .from('discord_team_roles')
    .delete()
    .eq('discord_id', pair.discordId)
    .eq('role_id', pair.roleId)
  if (error) throw new Error(`Failed to clear a team role: ${error.message}`)
}

async function setApproval(pairs: RolePair[], at: string | null): Promise<void> {
  const byRole = new Map<string, string[]>()
  for (const p of pairs) byRole.set(p.roleId, [...(byRole.get(p.roleId) ?? []), p.discordId])
  for (const [roleId, discordIds] of byRole) {
    const { error } = await supabaseAdmin
      .from('discord_team_roles')
      .update({ removal_approved_at: at })
      .eq('role_id', roleId)
      .in('discord_id', discordIds)
    if (error) throw new Error(`Failed to save the approval: ${error.message}`)
  }
}

/** What an admin sees next to a player Discord refused. */
function refusal(err: unknown): string {
  if (err instanceof DiscordApiError) {
    if (err.status === 404) return UNKNOWN_MEMBER
    if (err.status === 403) return 'Discord refused: the bot may not manage this role.'
    return `Discord returned an error (${err.status}).`
  }
  return 'Could not reach Discord.'
}

async function applyPlan(config: DiscordConfig, plan: RolePlan, report: RoleSyncReport) {
  await setApproval(plan.unapprove, null)
  for (const pair of plan.forget) await deleteRecord(pair)

  const add = async (pair: RolePair) => {
    await addMemberRole(config, pair.discordId, pair.roleId)
    await saveRecord(pair, true, null)
    report.added++
  }
  const remove = async (pair: RolePair) => {
    await removeMemberRole(config, pair.discordId, pair.roleId)
    await deleteRecord(pair)
    report.removed++
  }
  const recheck = async (pair: RolePair) => {
    const member = await getGuildMember(config, pair.discordId)
    if (!member) await saveRecord(pair, false, UNKNOWN_MEMBER)
    else if (!member.roles.includes(pair.roleId)) await add(pair)
    else await saveRecord(pair, true, null)
  }

  const jobs = [
    ...[
      ...plan.removals.map((pair) => ({ pair, run: remove, granted: true })),
      ...plan.adds.map((pair) => ({ pair, run: add, granted: false })),
    ].slice(0, MAX_CHANGES),
    ...plan.rechecks.slice(0, MAX_RECHECKS).map((pair) => ({ pair, run: recheck, granted: true })),
  ]
  const stopAt = Date.now() + BUDGET_MS
  for (const { pair, run, granted } of jobs) {
    if (Date.now() >= stopAt) return
    try {
      await run(pair)
    } catch (err) {
      // Rate limited: leave the rest for the next run.
      if (err instanceof DiscordApiError && err.status === 429) return
      await saveRecord(pair, granted, refusal(err))
      // A player outside the server is normal, and listed on the admin page.
      if (!(err instanceof DiscordApiError && err.status === 404))
        report.errors.push((err as Error).message)
    }
  }
}

/** One run of the minute sync. Never throws. */
export async function runRoleSync(): Promise<RoleSyncReport> {
  const report: RoleSyncReport = {
    configured: false,
    enabled: false,
    added: 0,
    removed: 0,
    held: 0,
    errors: [],
  }
  const config = liveConfig()
  if (!config) return report
  report.configured = true
  try {
    report.enabled = await isEnabled()
    if (!report.enabled) return report
    const [teams, records, guild] = await Promise.all([
      loadTeams(),
      loadRecords(),
      loadGuild(config),
    ])
    const problem = botProblem(guild)
    if (problem) throw new Error(problem)
    const plan = planRoles(teams, records, guild, Date.now())
    report.held = plan.held.length
    if (report.held > 0)
      report.errors.push(
        `${report.held} team role removals are waiting for approval at /admin/discord-roles.`
      )
    await applyPlan(config, plan, report)
  } catch (err) {
    report.errors.push((err as Error).message)
  }
  return report
}

export type RoleSyncOverview = {
  /** False where the bot isn't set up, such as a local sandbox. */
  configured: boolean
  enabled: boolean
  /** Why the sync can't run at all. */
  problem: string | null
  teams: PlannedTeam[]
  removals: Array<RolePair & { player: string; role: string; held: boolean; error: string | null }>
}

/** For the admin page: what the sync would do now. Changes nothing. */
export async function roleSyncOverview(): Promise<RoleSyncOverview> {
  const config = liveConfig()
  let problem: string | null = null
  const [enabled, teams, records, guild] = await Promise.all([
    isEnabled(),
    loadTeams(),
    loadRecords(),
    config
      ? loadGuild(config).catch((err: Error) => {
          console.warn('Failed to read Discord roles:', err)
          problem =
            err instanceof DiscordApiError ? "Discord's roles could not be read." : err.message
          return null
        })
      : null,
  ])
  if (guild) problem = botProblem(guild)
  const plan = planRoles(teams, records, guild, Date.now())

  // Every removal still to come, including ones Discord refused a moment ago.
  const held = new Set(plan.held.map(pairKey))
  const kept = new Set(
    teams.flatMap((t) =>
      t.members.flatMap((m) =>
        m.discordId && t.roleId ? pairKey({ discordId: m.discordId, roleId: t.roleId }) : []
      )
    )
  )
  const leaving = records.filter(
    (r) => r.granted && !kept.has(pairKey({ discordId: r.discord_id, roleId: r.role_id }))
  )
  const [people, named] = await Promise.all([
    supabaseAdmin
      .from('profiles')
      .select('discord_id, display_name')
      .in('discord_id', [...new Set(leaving.map((r) => r.discord_id))]),
    supabaseAdmin
      .from('teams')
      .select('name, discord_role_id')
      .in('discord_role_id', [...new Set(leaving.map((r) => r.role_id))]),
  ])
  const playerOf = new Map(
    (must(people, 'profiles') ?? []).map((p) => [p.discord_id, p.display_name as string | null])
  )
  const teamOf = new Map(
    (must(named, 'teams') ?? []).map((t) => [t.discord_role_id, t.name as string])
  )
  return {
    configured: config !== null,
    enabled,
    problem,
    teams: plan.teams,
    removals: leaving.map((r) => {
      const pair = { discordId: r.discord_id, roleId: r.role_id }
      return {
        ...pair,
        player: playerOf.get(r.discord_id) || `Discord user ${r.discord_id}`,
        role:
          guild?.roles.find((g) => g.id === r.role_id)?.name ??
          teamOf.get(r.role_id) ??
          `Role ${r.role_id}`,
        held: held.has(pairKey(pair)),
        error: r.error,
      }
    }),
  }
}

export async function setRoleSyncEnabled(enabled: boolean, adminProfileId: string): Promise<void> {
  const { error } = await supabaseAdmin.from('discord_role_sync').upsert({
    id: true,
    enabled,
    updated_by: adminProfileId,
    updated_at: new Date().toISOString(),
  })
  if (error) throw new Error(`Failed to save the role sync switch: ${error.message}`)
}

/** Approve held removals. Only ones that are still held count, whatever the page showed. */
export async function approveRemovals(pairs: RolePair[]): Promise<number> {
  const asked = new Set(pairs.map(pairKey))
  const [teams, records] = await Promise.all([loadTeams(), loadRecords()])
  const approved = planRoles(teams, records, null, Date.now()).held.filter((p) =>
    asked.has(pairKey(p))
  )
  await setApproval(approved, new Date().toISOString())
  return approved.length
}
