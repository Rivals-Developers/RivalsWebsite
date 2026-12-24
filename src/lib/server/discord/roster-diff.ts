/*
 * Roster snapshots and the difference between two of them. Pure, so the
 * publish flow and its Discord posts can be tested without a database.
 */

import {
  isRosterRole,
  membershipRoles,
  ROSTER_ROLES,
  sortRoles,
  splitRoles,
  type RosterRole,
} from '#lib/teams/roles.ts'

export type { RosterRole }

/** One roster spot, as stored in team_roster_announcements.roster. */
export type RosterEntry = {
  /** Display name: the Riot name without its tag, or the profile name. */
  name: string
  role: RosterRole
  /** Roles held besides `role`; left out when there are none. */
  extraRoles?: RosterRole[]
  profileId: string | null
  puuid: string | null
  /** Lower-cased full roster name (Riot ID or handle), the last-resort match key. */
  nameKey: string
}

export type RosterChange =
  | { type: 'added'; name: string; role: RosterRole; extraRoles?: RosterRole[] }
  | { type: 'removed'; name: string; role: RosterRole; extraRoles?: RosterRole[] }
  | {
      type: 'role'
      name: string
      from: RosterRole
      to: RosterRole
      extraFrom?: RosterRole[]
      extraTo?: RosterRole[]
    }

export function normalizeRole(role: unknown): RosterRole {
  return isRosterRole(role) ? role : 'player'
}

type HasRoles = { role: RosterRole; extraRoles?: RosterRole[] }

/** Everything the person does, in display order. */
export const rolesOf = (e: HasRoles): RosterRole[] => sortRoles([e.role, ...(e.extraRoles ?? [])])

/** `{ [key]: roles }`, or nothing when there are no extra roles. */
const extras = <K extends string>(key: K, value: unknown): { [P in K]?: RosterRole[] } => {
  const roles = Array.isArray(value) ? sortRoles(value.filter(isRosterRole)) : []
  return (roles.length > 0 ? { [key]: roles } : {}) as { [P in K]?: RosterRole[] }
}

/** The role fields of a roster entry, from its team_memberships row. */
export function entryRoles(row: { role?: string | null; metadata?: unknown }): HasRoles {
  const { role, extraRoles } = splitRoles(membershipRoles(row))
  return { role, ...extras('extraRoles', extraRoles) }
}

/** "Name#TAG" → "Name"; a bare handle stays as it is. */
export function displayName(playerName: string | null, fallback: string | null): string {
  const raw = (playerName ?? '').trim()
  const hash = raw.lastIndexOf('#')
  const name = hash > 0 ? raw.slice(0, hash).trim() : raw
  return name || fallback?.trim() || 'Unknown player'
}

/** The same person in two snapshots: any identity they share. */
function samePlayer(a: RosterEntry, b: RosterEntry): boolean {
  if (a.profileId && b.profileId) return a.profileId === b.profileId
  if (a.puuid && b.puuid) return a.puuid === b.puuid
  return Boolean(a.nameKey) && a.nameKey === b.nameKey
}

const roleOrder = (role: RosterRole) => ROSTER_ROLES.indexOf(role)

export function sortRoster(roster: RosterEntry[]): RosterEntry[] {
  return [...roster].sort(
    (a, b) => roleOrder(a.role) - roleOrder(b.role) || a.name.localeCompare(b.name)
  )
}

/**
 * What changed from `before` to `after`. Removing and re-adding someone (how
 * a role is changed today) shows as a role change, or as nothing at all.
 */
export function diffRosters(before: RosterEntry[], after: RosterEntry[]): RosterChange[] {
  const unmatched = [...before]
  const changes: RosterChange[] = []
  for (const next of sortRoster(after)) {
    const index = unmatched.findIndex((prev) => samePlayer(prev, next))
    if (index === -1) {
      changes.push({
        type: 'added',
        name: next.name,
        role: next.role,
        ...extras('extraRoles', next.extraRoles),
      })
      continue
    }
    const [prev] = unmatched.splice(index, 1)
    if (rolesOf(prev).join() !== rolesOf(next).join()) {
      changes.push({
        type: 'role',
        name: next.name,
        from: prev.role,
        to: next.role,
        ...extras('extraFrom', prev.extraRoles),
        ...extras('extraTo', next.extraRoles),
      })
    }
  }
  for (const prev of sortRoster(unmatched)) {
    changes.push({
      type: 'removed',
      name: prev.name,
      role: prev.role,
      ...extras('extraRoles', prev.extraRoles),
    })
  }
  return changes
}

/** Read a stored snapshot defensively: it is jsonb, written by older code too. */
export function parseRoster(value: unknown): RosterEntry[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
    .map((e) => ({
      name: String(e.name ?? 'Unknown player'),
      role: normalizeRole(e.role),
      ...extras('extraRoles', e.extraRoles),
      profileId: typeof e.profileId === 'string' ? e.profileId : null,
      puuid: typeof e.puuid === 'string' ? e.puuid : null,
      nameKey: typeof e.nameKey === 'string' ? e.nameKey : '',
    }))
}

export function parseChanges(value: unknown): RosterChange[] {
  if (!Array.isArray(value)) return []
  const out: RosterChange[] = []
  for (const c of value) {
    if (!c || typeof c !== 'object') continue
    const name = String((c as { name?: unknown }).name ?? 'Unknown player')
    const type = (c as { type?: unknown }).type
    if (type === 'added' || type === 'removed') {
      out.push({
        type,
        name,
        role: normalizeRole((c as { role?: unknown }).role),
        ...extras('extraRoles', (c as { extraRoles?: unknown }).extraRoles),
      })
    } else if (type === 'role') {
      out.push({
        type,
        name,
        from: normalizeRole((c as { from?: unknown }).from),
        to: normalizeRole((c as { to?: unknown }).to),
        ...extras('extraFrom', (c as { extraFrom?: unknown }).extraFrom),
        ...extras('extraTo', (c as { extraTo?: unknown }).extraTo),
      })
    }
  }
  return out
}
