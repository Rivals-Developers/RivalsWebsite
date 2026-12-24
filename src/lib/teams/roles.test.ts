import { describe, expect, it } from 'vitest'
import {
  hasRoleConflict,
  membershipRoles,
  notableRoles,
  splitRoles,
  toggleRole,
  type RosterRole,
} from './roles'

describe('toggleRole', () => {
  it('adds coach to a sub and takes it away again', () => {
    expect(toggleRole(['substitute'], 'coach')).toEqual(['substitute', 'coach'])
    expect(toggleRole(['substitute', 'coach'], 'coach')).toEqual(['substitute'])
  })

  it('swaps one playing role for another, keeping staff roles', () => {
    expect(toggleRole(['player', 'coach'], 'substitute')).toEqual(['substitute', 'coach'])
  })

  it('never leaves someone without a role', () => {
    expect(toggleRole(['coach'], 'coach')).toEqual(['coach'])
  })
})

it('allows only one playing role', () => {
  expect(hasRoleConflict(['player', 'substitute'])).toBe(true)
  expect(hasRoleConflict(['substitute', 'coach', 'manager'])).toBe(false)
})

describe('stored roles', () => {
  it.each<[RosterRole[], RosterRole]>([
    [['substitute', 'coach'], 'substitute'],
    [['captain', 'coach'], 'captain'],
    // Managers have captain rights, which are read from the main role.
    [['player', 'manager'], 'manager'],
  ])('%j is kept under %s and reads back whole', (roles, main) => {
    const { role, extraRoles } = splitRoles(roles)
    expect(role).toBe(main)
    expect(membershipRoles({ role, metadata: { extra_roles: extraRoles } })).toEqual(roles)
  })

  it('reads older rows and ignores junk', () => {
    expect(membershipRoles({ role: 'coach', metadata: {} })).toEqual(['coach'])
    expect(membershipRoles({ role: 'player', metadata: { extra_roles: ['wizard', 3] } })).toEqual([
      'player',
    ])
  })
})

it('labels everyone who is more than a player', () => {
  expect(notableRoles(['player'])).toBeNull()
  expect(notableRoles(['substitute', 'coach'])).toBe('Sub / Coach')
})
