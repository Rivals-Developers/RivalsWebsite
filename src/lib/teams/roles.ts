/*
 * Roster roles. A person holds at most one playing role (captain, player or
 * sub) plus any staff roles, e.g. Sub and Coach.
 *
 * team_memberships.role keeps the main role, and any others sit in
 * metadata.extra_roles. The main role is always the one with the most rights,
 * so captain and manager checks only need to read `role`.
 */

/** Display order. */
export const ROSTER_ROLES = ['captain', 'player', 'substitute', 'coach', 'manager'] as const
export type RosterRole = (typeof ROSTER_ROLES)[number]

export const ROLE_LABEL: Record<RosterRole, string> = {
  captain: 'Captain',
  player: 'Player',
  substitute: 'Sub',
  coach: 'Coach',
  manager: 'Manager',
}

const PLAYING_ROLES: readonly RosterRole[] = ['captain', 'player', 'substitute']
const MAIN_ROLE_ORDER: readonly RosterRole[] = [
  'captain',
  'manager',
  'player',
  'substitute',
  'coach',
]

export const isRosterRole = (value: unknown): value is RosterRole =>
  (ROSTER_ROLES as readonly unknown[]).includes(value)

/** Unique, in display order. */
export function sortRoles(roles: readonly RosterRole[]): RosterRole[] {
  return ROSTER_ROLES.filter((role) => roles.includes(role))
}

export const hasRoleConflict = (roles: readonly RosterRole[]) =>
  sortRoles(roles).filter((role) => PLAYING_ROLES.includes(role)).length > 1

/** Turn a role on or off: playing roles replace each other, and one role always stays. */
export function toggleRole(roles: readonly RosterRole[], role: RosterRole): RosterRole[] {
  if (roles.includes(role)) {
    return roles.length > 1 ? sortRoles(roles.filter((r) => r !== role)) : [...roles]
  }
  const kept = PLAYING_ROLES.includes(role)
    ? roles.filter((r) => !PLAYING_ROLES.includes(r))
    : roles
  return sortRoles([...kept, role])
}

/** The main role, and the rest in display order. */
export function splitRoles(roles: readonly RosterRole[]): {
  role: RosterRole
  extraRoles: RosterRole[]
} {
  const role = MAIN_ROLE_ORDER.find((r) => roles.includes(r)) ?? 'player'
  return { role, extraRoles: sortRoles(roles).filter((r) => r !== role) }
}

/** Every role on a team_memberships row, in display order. */
export function membershipRoles(row: { role?: string | null; metadata?: unknown }): RosterRole[] {
  const extra = (row.metadata as { extra_roles?: unknown } | null | undefined)?.extra_roles
  return sortRoles([
    isRosterRole(row.role) ? row.role : 'player',
    ...(Array.isArray(extra) ? extra.filter(isRosterRole) : []),
  ])
}

/** "Sub / Coach" */
export const formatRoles = (roles: readonly RosterRole[]) =>
  sortRoles(roles)
    .map((role) => ROLE_LABEL[role])
    .join(' / ')

/** As `formatRoles`, but null for someone who is only a player, which needs no label. */
export const notableRoles = (roles: readonly RosterRole[]) =>
  roles.every((role) => role === 'player') ? null : formatRoles(roles)
