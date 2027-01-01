import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildProfileMatcher,
  rematchPlayerMatchMapStatsForBase,
} from '#lib/server/imports/matching.ts'
import { normalizedProfileNameKeys } from '#lib/server/players/claim-relink.ts'

// The database is the in-memory fake. Follow-on work (stat rebuilds, accolades,
// batch regeneration) is mocked so each test shows only the relink decisions.
vi.mock('#lib/supabase/admin.ts', async () => ({
  supabaseAdmin: (await import('#lib/server/players/fake-supabase.ts')).supabaseAdmin,
}))
vi.mock('#lib/server/imports/matching.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#lib/server/imports/matching.ts')>()),
  rebuildPlayerMatchStats: vi.fn(async () => {}),
}))
vi.mock('#lib/server/accolades/season-sync.ts', () => ({
  syncSeasonAccoladesSafely: vi.fn(async () => {}),
}))
vi.mock('#lib/server/stats/from-matches.ts', () => ({
  regenerateBatchesHoldingMatches: vi.fn(async () => 0),
}))

import { syncSeasonAccoladesSafely } from '#lib/server/accolades/season-sync.ts'
import { rebuildPlayerMatchStats } from '#lib/server/imports/matching.ts'
import { regenerateBatchesHoldingMatches } from '#lib/server/stats/from-matches.ts'
import {
  claimRelinkAfterProfileUpdate,
  relinkPlayerMatchMapStatsForClaim,
  relinkTeamMembershipsForClaim,
  syncRivalsGroupStatsByProfileNames,
} from '#lib/server/players/claim-relink.ts'
import {
  failRpc,
  failWrites,
  resetFakeDb,
  rowsOf,
  type Row,
} from '#lib/server/players/fake-supabase.ts'

describe('normalizedProfileNameKeys', () => {
  it('collects unique normalized names from the profile and its accounts', () => {
    const keys = normalizedProfileNameKeys({ id: 'x', display_name: 'Foo Bar' }, [
      { riot_name: 'foo bar' },
      { riot_name: 'Other' },
    ])
    expect(keys.has('foo bar')).toBe(true)
    expect(keys.has('other')).toBe(true)
    expect(keys.size).toBe(2)
  })

  it('omits empty fields', () => {
    const keys = normalizedProfileNameKeys({ id: 'x', display_name: null }, [{ riot_name: 'rize' }])
    expect(keys.has('rize')).toBe(true)
    expect(keys.size).toBe(1)
  })
})

describe('buildProfileMatcher (used by match map relink)', () => {
  it('resolves tag suffix to profile id', () => {
    const id = '49a4217d-7052-4cfe-a6b3-6d521a46b2b6'
    const matcher = buildProfileMatcher(
      [{ id, display_name: null }],
      [{ profile_id: id, riot_name: 'rize', riot_tag: null, riot_puuid: null }]
    )
    expect(matcher.resolve('rize')).toBe(id)
    expect(matcher.resolve('rize#1234')).toBe(id)
    expect(matcher.resolve('RIZE')).toBe(id)
  })
})

// ---------------------------------------------------------------------------
// Seeds for the relink tests below.
// ---------------------------------------------------------------------------

const A = 'profile-a'
const B = 'profile-b'
const S1 = 'season-1'
const S2 = 'season-2'
const TX = 'team-x'
const TY = 'team-y'

const PROFILES = [
  { id: A, display_name: 'Alice' },
  { id: B, display_name: 'Bob' },
]

/** Alice's approved primary Riot ID, Rize#NA1, with a PUUID. */
const ALICE_RIZE: Row = {
  id: 'acc-rize',
  profile_id: A,
  riot_name: 'Rize',
  riot_tag: 'NA1',
  puuid: 'p-rize',
  is_primary: true,
  status: 'approved',
  created_at: '2026-01-01T00:00:00.000Z',
}

/** A name-only roster spot: nobody linked yet. */
const nameOnly = (id: string, name: string, season: string, team = TX): Row => ({
  id,
  player_name: name,
  profile_id: null,
  team_id: team,
  season_id: season,
  is_active: true,
  left_at: null,
})

/** A roster spot a profile already holds. */
const seated = (id: string, profileId: string, team: string, season: string): Row => ({
  id,
  player_name: null,
  profile_id: profileId,
  team_id: team,
  season_id: season,
  is_active: true,
  left_at: null,
})

const team = (id: string) => rowsOf('team_memberships').find((r) => r.id === id)

const mapRow = (id: string, over: Row): Row => ({
  id,
  match_id: 'M-default',
  player_name: 'Nobody',
  puuid: null,
  metadata: null,
  profile_id: null,
  ...over,
})
const mapOf = (id: string) => rowsOf('player_match_map_stats').find((r) => r.id === id)

beforeEach(() => {
  resetFakeDb({ profiles: PROFILES, riot_accounts: [ALICE_RIZE] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(rebuildPlayerMatchStats).mockReset()
  vi.mocked(rebuildPlayerMatchStats).mockResolvedValue(undefined)
  vi.mocked(syncSeasonAccoladesSafely).mockClear()
  vi.mocked(regenerateBatchesHoldingMatches).mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('relinkTeamMembershipsForClaim', () => {
  it('links the name-only spot whose name is one of the player’s names, and no other', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'rize', S1), nameOnly('n2', 'Someone', S1)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')).toMatchObject({ profile_id: A, is_active: true })
    expect(team('n2')).toMatchObject({ profile_id: null })
  })

  it('matches bare and name#tag account names regardless of case and spacing', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', '  RIZE ', S1), nameOnly('n2', 'rize#na1', S2)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out.linked).toBe(2)
    expect(team('n1')?.profile_id).toBe(A)
    expect(team('n2')?.profile_id).toBe(A)
  })

  it('retires a spot the player already holds on the same team that season, as a duplicate', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [seated('mem', A, TX, S1), nameOnly('n1', 'Rize', S1, TX)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 1, conflicts: 0 })
    expect(team('n1')).toMatchObject({ is_active: false, profile_id: null })
    expect(team('n1')?.left_at).toEqual(expect.any(String))
    expect(team('mem')).toMatchObject({ is_active: true, left_at: null })
  })

  it('treats a spot on a different team that season as a conflict, and leaves it alone', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [seated('mem', A, TY, S1), nameOnly('n1', 'Rize', S1, TX)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 1 })
    expect(team('n1')).toMatchObject({ profile_id: null, is_active: true })
  })

  it('rosters are per season: a spot in another season does not block the link', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [seated('mem', A, TY, S1), nameOnly('n1', 'Rize', S2, TX)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBe(A)
  })

  it('of two candidates for one season, links the first and sends the second to review', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'Rize', S1, TX), nameOnly('n2', 'Rize#NA1', S1, TY)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 1 })
    const claimed = [team('n1'), team('n2')].filter((r) => r?.profile_id === A)
    expect(claimed).toHaveLength(1)
  })

  it('an ended membership does not hold the player’s spot', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [
        { ...seated('old', A, TY, S1), left_at: '2026-02-01T00:00:00.000Z' },
        nameOnly('n1', 'Rize', S1, TX),
      ],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBe(A)
  })

  it('with no name to match on, links nothing', async () => {
    resetFakeDb({
      profiles: [{ id: A, display_name: null }],
      riot_accounts: [],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBeNull()
  })

  it('throws when the profile does not exist', async () => {
    await expect(relinkTeamMembershipsForClaim('nobody')).rejects.toThrow(
      'Failed to load profile for team relink'
    )
  })

  it('throws, and reports the failure, when a duplicate cannot be retired', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [seated('mem', A, TX, S1), nameOnly('n1', 'Rize', S1, TX)],
    })
    failWrites('team_memberships', 'update')

    await expect(relinkTeamMembershipsForClaim(A)).rejects.toThrow(
      'Failed to deactivate duplicate name-only team memberships'
    )
  })

  it('leaves a name-only spot unclaimed when two profiles share that name', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Alice' },
        { id: B, display_name: 'Bob' },
      ],
      riot_accounts: [
        ALICE_RIZE,
        { ...ALICE_RIZE, id: 'acc-b', profile_id: B, riot_tag: 'EU1', puuid: 'p-b' },
      ],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBeNull()
  })

  it('does not claim a spot whose name belongs to another player’s approved Riot account', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Rize' },
        { id: B, display_name: 'Bob' },
      ],
      riot_accounts: [
        {
          id: 'acc-bob-rize',
          profile_id: B,
          riot_name: 'Rize',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBeNull()
  })

  it('does not claim a spot carrying another player’s PUUID, even when the name matches', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [
        ALICE_RIZE,
        {
          id: 'acc-bob',
          profile_id: B,
          riot_name: 'Bobby',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      team_memberships: [{ ...nameOnly('n1', 'Rize', S1), puuid: 'p-b' }],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBeNull()
  })

  it('links a spot by PUUID even when the stored handle is an old name', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [{ ...nameOnly('n1', 'OldHandle', S1), puuid: 'p-rize' }],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBe(A)
  })

  it.each(['captain', 'manager'])(
    'links a player slot but leaves a %s slot for an admin, even by PUUID',
    async (role) => {
      resetFakeDb({
        profiles: PROFILES,
        riot_accounts: [ALICE_RIZE],
        team_memberships: [
          { ...nameOnly('lead', 'Rize', S1), role, puuid: 'p-rize' },
          { ...nameOnly('plain', 'Rize', S2), role: 'player' },
        ],
      })

      const out = await relinkTeamMembershipsForClaim(A)

      expect(out).toEqual({ linked: 1, duplicatesDeactivated: 0, conflicts: 1 })
      expect(team('lead')).toMatchObject({ profile_id: null, is_active: true })
      expect(team('plain')?.profile_id).toBe(A)
    }
  )

  it('does not link a spot that matches only the display name', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'Alice', S1)],
    })

    const out = await relinkTeamMembershipsForClaim(A)

    expect(out).toEqual({ linked: 0, duplicatesDeactivated: 0, conflicts: 0 })
    expect(team('n1')?.profile_id).toBeNull()
  })

  it('throws when a spot cannot be linked', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
    })
    failWrites('team_memberships', 'update')

    await expect(relinkTeamMembershipsForClaim(A)).rejects.toThrow(
      'Failed to link named team memberships'
    )
  })
})

describe('relinkPlayerMatchMapStatsForClaim', () => {
  it('links unclaimed map rows under the player’s names and reports only their matches', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice' }),
        mapRow('m2', { match_id: 'M1', player_name: 'Rize#NA1' }),
        mapRow('m3', { match_id: 'M2', player_name: 'Bob' }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out).toEqual({ rowsLinked: 2, matchIds: ['M1'] })
    expect(mapOf('m1')?.profile_id).toBe(A)
    expect(mapOf('m2')?.profile_id).toBe(A)
    expect(mapOf('m3')?.profile_id).toBeNull()
  })

  it('links a row by PUUID after a rename, including a PUUID that sits only in metadata', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'OldName', puuid: 'p-rize' }),
        mapRow('m2', { match_id: 'M2', player_name: 'Other', metadata: { puuid: 'p-rize' } }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out.rowsLinked).toBe(2)
    expect(out.matchIds.sort()).toEqual(['M1', 'M2'])
  })

  it('matches bare player names case-insensitively', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'alice' }),
        mapRow('m2', { match_id: 'M2', player_name: 'RIZE' }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out.rowsLinked).toBe(2)
    expect(out.matchIds.sort()).toEqual(['M1', 'M2'])
    expect(mapOf('m1')?.profile_id).toBe(A)
    expect(mapOf('m2')?.profile_id).toBe(A)
  })

  it('does not take a row whose PUUID (column or metadata) belongs to another player, even when the name matches', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [
        ALICE_RIZE,
        {
          id: 'acc-bob',
          profile_id: B,
          riot_name: 'Bobby',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice', puuid: 'p-b' }),
        mapRow('m2', { match_id: 'M2', player_name: 'Alice', metadata: { puuid: 'p-b' } }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out).toEqual({ rowsLinked: 0, matchIds: [] })
    expect(mapOf('m1')?.profile_id).toBeNull()
    expect(mapOf('m2')?.profile_id).toBeNull()
  })

  it('leaves a name that two profiles answer to unclaimed, while still matching a unique name#tag', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Alice' },
        { id: B, display_name: 'Alice' },
      ],
      riot_accounts: [
        {
          id: 'acc-a-twin',
          profile_id: A,
          riot_name: 'Twin',
          riot_tag: 'NA1',
          puuid: 'p-a',
          is_primary: true,
          status: 'approved',
        },
        {
          id: 'acc-b-twin',
          profile_id: B,
          riot_name: 'Twin',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice' }),
        mapRow('m2', { match_id: 'M2', player_name: 'Twin' }),
        mapRow('m3', { match_id: 'M3', player_name: 'Twin#NA1' }),
        mapRow('m4', { match_id: 'M4', player_name: 'Twin#EU1' }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out).toEqual({ rowsLinked: 1, matchIds: ['M3'] })
    expect(mapOf('m1')?.profile_id).toBeNull()
    expect(mapOf('m2')?.profile_id).toBeNull()
    expect(mapOf('m3')?.profile_id).toBe(A)
    expect(mapOf('m4')?.profile_id).toBeNull()
  })

  it('does not claim a display-name match when another player holds that approved Riot name', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Rize' },
        { id: B, display_name: 'Bob' },
      ],
      riot_accounts: [
        {
          id: 'acc-bob-rize',
          profile_id: B,
          riot_name: 'Rize',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      player_match_map_stats: [mapRow('m1', { match_id: 'M1', player_name: 'Rize' })],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out).toEqual({ rowsLinked: 0, matchIds: [] })
    expect(mapOf('m1')?.profile_id).toBeNull()
  })

  it('leaves rows another profile already claimed alone', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice', profile_id: B }),
      ],
    })

    const out = await relinkPlayerMatchMapStatsForClaim(A)

    expect(out).toEqual({ rowsLinked: 0, matchIds: [] })
    expect(mapOf('m1')?.profile_id).toBe(B)
  })

  it('a profile with no name and no PUUID links nothing', async () => {
    resetFakeDb({
      profiles: [{ id: A, display_name: null }],
      riot_accounts: [],
      player_match_map_stats: [mapRow('m1', { match_id: 'M1', player_name: 'Alice' })],
    })

    expect(await relinkPlayerMatchMapStatsForClaim(A)).toEqual({ rowsLinked: 0, matchIds: [] })
    expect(mapOf('m1')?.profile_id).toBeNull()
  })

  it('throws when the candidate rows cannot be read', async () => {
    failWrites('player_match_map_stats', 'select')
    await expect(relinkPlayerMatchMapStatsForClaim(A)).rejects.toThrow(
      'Failed to load unmatched player match map stats'
    )
  })

  it('throws when the matched rows cannot be updated', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [mapRow('m1', { match_id: 'M1', player_name: 'Alice' })],
    })
    failWrites('player_match_map_stats', 'update')
    await expect(relinkPlayerMatchMapStatsForClaim(A)).rejects.toThrow(
      'Failed to update player match map stats with profile id'
    )
  })
})

describe('syncRivalsGroupStatsByProfileNames', () => {
  it('claims unclaimed rivals rows under the player’s names, case-insensitively, and counts them', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      rivals_group_stats: [
        { id: 'g1', player_name: 'alice', profile_id: null },
        { id: 'g2', player_name: 'rize#na1', profile_id: null },
        { id: 'g3', player_name: 'RIZE', profile_id: null },
        { id: 'g4', player_name: 'Bob', profile_id: null },
        { id: 'g5', player_name: 'Alice', profile_id: B },
      ],
    })

    const total = await syncRivalsGroupStatsByProfileNames(A)

    expect(total).toBe(3)
    expect(
      ['g1', 'g2', 'g3'].map(
        (id) => rowsOf('rivals_group_stats').find((r) => r.id === id)?.profile_id
      )
    ).toEqual([A, A, A])
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g4')?.profile_id).toBeNull()
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g5')?.profile_id).toBe(B)
  })

  it('leaves rivals rows unclaimed when two profiles share the name, while claiming unique name#tag', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Alice' },
        { id: B, display_name: 'Alice' },
      ],
      riot_accounts: [
        {
          id: 'acc-a-twin',
          profile_id: A,
          riot_name: 'Twin',
          riot_tag: 'NA1',
          puuid: 'p-a',
          is_primary: true,
          status: 'approved',
        },
        {
          id: 'acc-b-twin',
          profile_id: B,
          riot_name: 'Twin',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      rivals_group_stats: [
        { id: 'g1', player_name: 'Alice', profile_id: null },
        { id: 'g2', player_name: 'Twin', profile_id: null },
        { id: 'g3', player_name: 'Twin#NA1', profile_id: null },
        { id: 'g4', player_name: 'Twin#EU1', profile_id: null },
      ],
    })

    const total = await syncRivalsGroupStatsByProfileNames(A)

    expect(total).toBe(1)
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g1')?.profile_id).toBeNull()
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g2')?.profile_id).toBeNull()
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g3')?.profile_id).toBe(A)
    expect(rowsOf('rivals_group_stats').find((r) => r.id === 'g4')?.profile_id).toBeNull()
  })

  it('throws when the profile does not exist', async () => {
    await expect(syncRivalsGroupStatsByProfileNames('nobody')).rejects.toThrow(
      'Failed to load profile for rivals group stats sync'
    )
  })
})

describe('rematchPlayerMatchMapStatsForBase', () => {
  it('claims unambiguous rows and leaves another player’s PUUID, shared names, and LIKE lookalikes alone', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'a_b' },
        { id: B, display_name: 'Bob' },
      ],
      riot_accounts: [
        {
          id: 'acc-a',
          profile_id: A,
          riot_name: 'a_b',
          riot_tag: 'NA1',
          puuid: 'p-a',
          is_primary: true,
          status: 'approved',
        },
        {
          id: 'acc-b',
          profile_id: B,
          riot_name: 'Bobby',
          riot_tag: 'EU1',
          puuid: 'p-b',
          is_primary: true,
          status: 'approved',
        },
      ],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', team_id: TX, player_name: 'a_b' }),
        mapRow('m2', { match_id: 'M1', team_id: TX, player_name: 'A_B#NA1' }),
        mapRow('m3', { match_id: 'M2', team_id: TX, player_name: 'a_b', puuid: 'p-b' }),
        mapRow('m4', {
          match_id: 'M3',
          team_id: TX,
          player_name: 'a_b',
          metadata: { puuid: 'p-b' },
        }),
        mapRow('m5', { match_id: 'M4', team_id: TX, player_name: 'axb' }),
      ],
    })

    const out = await rematchPlayerMatchMapStatsForBase(A, 'a_b')

    expect(out).toEqual({ updated: 2, rebuiltMatches: 1 })
    expect(mapOf('m1')?.profile_id).toBe(A)
    expect(mapOf('m2')?.profile_id).toBe(A)
    expect(mapOf('m3')?.profile_id).toBeNull()
    expect(mapOf('m4')?.profile_id).toBeNull()
    expect(mapOf('m5')?.profile_id).toBeNull()
    expect(rowsOf('player_match_stats')).toHaveLength(1)
    expect(rowsOf('player_match_stats')[0]).toMatchObject({ match_id: 'M1', profile_id: A })
  })

  it('leaves a shared base name unclaimed when two profiles answer to it', async () => {
    resetFakeDb({
      profiles: [
        { id: A, display_name: 'Twin' },
        { id: B, display_name: 'Twin' },
      ],
      riot_accounts: [],
      player_match_map_stats: [mapRow('m1', { match_id: 'M1', player_name: 'Twin' })],
    })

    const out = await rematchPlayerMatchMapStatsForBase(A, 'Twin')

    expect(out).toEqual({ updated: 0, rebuiltMatches: 0 })
    expect(mapOf('m1')?.profile_id).toBeNull()
  })
})

describe('claimRelinkAfterProfileUpdate', () => {
  it('reports each link, rebuilds the newly linked matches and those already carrying the profile', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice' }),
        mapRow('m0', { match_id: 'M0', player_name: 'Alice', profile_id: A }),
      ],
    })

    const out = await claimRelinkAfterProfileUpdate(A)

    expect(out).toEqual({
      teamMembershipsLinked: 1,
      teamMembershipDuplicatesDeactivated: 0,
      teamMembershipConflicts: 0,
      matchMapRowsLinked: 1,
      matchesRebuilt: 2,
      rivalsGroupStatsRowsUpdated: 0,
    })
    const rebuilt = vi
      .mocked(rebuildPlayerMatchStats)
      .mock.calls.map((c) => c[0])
      .sort()
    expect(rebuilt).toEqual(['M0', 'M1'])
    expect(syncSeasonAccoladesSafely).toHaveBeenCalledWith({ profileId: A })
    // Only the newly linked match's batches are stale; M0 was already in them.
    expect(regenerateBatchesHoldingMatches).toHaveBeenCalledWith(['M1'])
  })

  it('a login that links nothing skips accolades and batch regeneration, but still rebuilds the matches it has', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m0', { match_id: 'M0', player_name: 'Alice', profile_id: A }),
      ],
    })

    const out = await claimRelinkAfterProfileUpdate(A)

    expect(out).toMatchObject({
      teamMembershipsLinked: 0,
      matchMapRowsLinked: 0,
      matchesRebuilt: 1,
    })
    expect(vi.mocked(rebuildPlayerMatchStats).mock.calls.map((c) => c[0])).toEqual(['M0'])
    expect(syncSeasonAccoladesSafely).not.toHaveBeenCalled()
    expect(regenerateBatchesHoldingMatches).not.toHaveBeenCalled()
  })

  it('a failed rebuild does not stop the other rebuilds or the relink result', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      player_match_map_stats: [
        mapRow('m1', { match_id: 'M1', player_name: 'Alice' }),
        mapRow('m0', { match_id: 'M0', player_name: 'Alice', profile_id: A }),
      ],
    })
    vi.mocked(rebuildPlayerMatchStats).mockImplementation(async (id: string) => {
      if (id === 'M1') throw new Error('rebuild blew up')
    })

    const out = await claimRelinkAfterProfileUpdate(A)

    expect(out).toMatchObject({ matchMapRowsLinked: 1, matchesRebuilt: 2 })
    expect(
      vi
        .mocked(rebuildPlayerMatchStats)
        .mock.calls.map((c) => c[0])
        .sort()
    ).toEqual(['M0', 'M1'])
  })

  it('a failed rivals sync or rematch is logged and does not undo the team link', async () => {
    resetFakeDb({
      profiles: PROFILES,
      riot_accounts: [ALICE_RIZE],
      team_memberships: [nameOnly('n1', 'Rize', S1)],
      rivals_group_stats: [{ id: 'g1', player_name: 'Alice', profile_id: null }],
    })
    failWrites('rivals_group_stats', 'update')
    failRpc('rematch_rivals_group_stats')

    const out = await claimRelinkAfterProfileUpdate(A)

    expect(out).toMatchObject({ teamMembershipsLinked: 1, rivalsGroupStatsRowsUpdated: 0 })
    expect(team('n1')?.profile_id).toBe(A)
  })
})
