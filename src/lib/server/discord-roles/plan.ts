/*
 * Works out which team roles to give and take away. No database or Discord
 * calls, so the rules can be tested on their own; `sync.ts` carries them out.
 */

/** More removals than this at once wait for an admin: it is usually a new season or a mistake. */
export const MAX_UNAPPROVED_REMOVALS = 10
/** How long to wait before asking Discord again about something it refused. */
const RETRY_MS = 15 * 60_000
/** How often to check that a player still has the role the bot gave them. */
const RECHECK_MS = 60 * 60_000

export type RolePair = { discordId: string; roleId: string }

export type RoleTeam = {
  id: string
  name: string
  seasonId: string
  roleId: string | null
  members: Array<{ name: string; discordId: string | null }>
}

/** A `discord_team_roles` row. */
export type RoleRecord = {
  discord_id: string
  role_id: string
  granted: boolean
  error: string | null
  checked_at: string
  removal_approved_at: string | null
}

/** A role as Discord's API returns it. */
export type GuildRole = {
  id: string
  name: string
  position: number
  managed: boolean
  permissions: string
}

export type Guild = { id: string; roles: GuildRole[]; botRoleIds: string[] }

export type MemberState = 'has' | 'pending' | 'failed' | 'blocked' | 'unlinked'

export type PlannedTeam = {
  id: string
  name: string
  roleName: string | null
  /** Why nobody on this team gets a role, or null when they can. */
  problem: string | null
  members: Array<{ name: string; state: MemberState; error: string | null }>
}

export type RolePlan = {
  teams: PlannedTeam[]
  adds: RolePair[]
  /** Given a while ago: check the player still has it. */
  rechecks: RolePair[]
  removals: RolePair[]
  /** Removals waiting for an admin's approval. */
  held: RolePair[]
  /** Never given and no longer wanted, so only the record goes. */
  forget: RolePair[]
  /** Approved for removal, but the player is back on the team. */
  unapprove: RolePair[]
}

const ADMINISTRATOR = 1n << 3n
const MANAGE_ROLES = 1n << 28n

/** Permissions a team role must not carry: a mistyped role id would hand them to a whole roster. */
const STAFF_PERMISSIONS =
  (1n << 1n) | // Kick Members
  (1n << 2n) | // Ban Members
  ADMINISTRATOR |
  (1n << 4n) | // Manage Channels
  (1n << 5n) | // Manage Server
  (1n << 7n) | // View Audit Log
  (1n << 13n) | // Manage Messages
  MANAGE_ROLES |
  (1n << 29n) | // Manage Webhooks
  (1n << 33n) | // Manage Events
  (1n << 34n) | // Manage Threads
  (1n << 40n) | // Timeout Members
  (1n << 44n) // Create Events, which creates matches on the site

export const pairKey = (p: RolePair) => `${p.discordId}:${p.roleId}`

const botRoles = (guild: Guild) =>
  // Everyone has the @everyone role, whose id is the server's.
  guild.roles.filter((r) => r.id === guild.id || guild.botRoleIds.includes(r.id))

/** Why the bot can't manage any role, or null when it can. */
export function botProblem(guild: Guild): string | null {
  const permissions = botRoles(guild).reduce((all, r) => all | BigInt(r.permissions), 0n)
  return permissions & (ADMINISTRATOR | MANAGE_ROLES)
    ? null
    : 'The bot needs the Manage Roles permission in Discord.'
}

/** Why this role can't be used as a team role, or null when it can. */
function roleProblem(guild: Guild, roleId: string): string | null {
  const role = guild.roles.find((r) => r.id === roleId)
  if (!role) return 'No role in the Discord server has this ID.'
  if (role.id === guild.id || role.managed)
    return `Discord doesn't let anyone give out ${role.name}.`
  if (BigInt(role.permissions) & STAFF_PERMISSIONS)
    return `${role.name} has staff permissions, so it isn't given to players.`
  const top = Math.max(...botRoles(guild).map((r) => r.position))
  if (role.position >= top)
    return `Move the bot's role above ${role.name} in Server Settings → Roles.`
  return null
}

/** `guild` is null when Discord can't be asked; the roles then aren't checked. */
export function planRoles(
  teams: RoleTeam[],
  records: RoleRecord[],
  guild: Guild | null,
  now: number
): RolePlan {
  const plan: RolePlan = {
    teams: [],
    adds: [],
    rechecks: [],
    removals: [],
    held: [],
    forget: [],
    unapprove: [],
  }
  const recordOf = new Map(
    records.map((r) => [pairKey({ discordId: r.discord_id, roleId: r.role_id }), r])
  )
  /** Everyone rostered, including on teams with a problem: that must not cost them their role. */
  const wanted = new Set<string>()
  const queued = new Set<string>()

  for (const team of teams) {
    const { roleId } = team
    const sharing = teams.find(
      (t) => t.id !== team.id && roleId && t.roleId === roleId && t.seasonId === team.seasonId
    )
    const problem = !roleId
      ? 'No Discord role ID. Set it in Admin → Teams.'
      : sharing
        ? `${sharing.name} has the same role ID.`
        : guild && roleProblem(guild, roleId)

    const members = team.members.map(({ name, discordId }) => {
      if (!discordId) return { name, state: 'unlinked' as const, error: null }
      if (!roleId) return { name, state: 'blocked' as const, error: null }
      const pair = { discordId, roleId }
      const key = pairKey(pair)
      wanted.add(key)
      const record = recordOf.get(key)
      const age = record ? now - Date.parse(record.checked_at) : Infinity
      if (!problem && !queued.has(key)) {
        queued.add(key)
        if (!record?.granted && age >= RETRY_MS) plan.adds.push(pair)
        if (record?.granted && age >= RECHECK_MS) plan.rechecks.push(pair)
      }
      if (record?.granted) return { name, state: 'has' as const, error: null }
      if (problem) return { name, state: 'blocked' as const, error: null }
      if (record?.error) return { name, state: 'failed' as const, error: record.error }
      return { name, state: 'pending' as const, error: null }
    })
    plan.teams.push({
      id: team.id,
      name: team.name,
      roleName: guild?.roles.find((r) => r.id === roleId)?.name ?? null,
      problem,
      members,
    })
  }

  const unapproved: RoleRecord[] = []
  const due: RoleRecord[] = []
  for (const record of records) {
    const pair = { discordId: record.discord_id, roleId: record.role_id }
    if (wanted.has(pairKey(pair))) {
      if (record.removal_approved_at) plan.unapprove.push(pair)
    } else if (!record.granted) plan.forget.push(pair)
    else (record.removal_approved_at ? due : unapproved).push(record)
  }
  const toPair = (r: RoleRecord) => ({ discordId: r.discord_id, roleId: r.role_id })
  if (unapproved.length > MAX_UNAPPROVED_REMOVALS) plan.held = unapproved.map(toPair)
  else due.push(...unapproved)
  plan.removals = due
    // One Discord refused waits before the next try.
    .filter((r) => !r.error || now - Date.parse(r.checked_at) >= RETRY_MS)
    .map(toPair)

  // Longest unchecked first, so everyone gets a turn.
  const checkedAt = (p: RolePair) => Date.parse(recordOf.get(pairKey(p))!.checked_at)
  plan.rechecks.sort((a, b) => checkedAt(a) - checkedAt(b))
  return plan
}
