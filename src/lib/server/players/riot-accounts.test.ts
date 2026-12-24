import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Riot API is the only outside call; the database is the in-memory fake.
vi.mock('#lib/supabase/admin.ts', async () => ({
  supabaseAdmin: (await import('#lib/server/players/fake-supabase.ts')).supabaseAdmin,
}))
vi.mock('#lib/server/riot/henrik.ts', () => {
  class RiotLookupError extends Error {
    status: number
    retryAfterMs: number | null = null
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  }
  return { RiotLookupError, fetchAccount: vi.fn() }
})

import { fetchAccount, RiotLookupError } from '#lib/server/riot/henrik.ts'
import { failWrites, resetFakeDb, rowsOf, type Row } from '#lib/server/players/fake-supabase.ts'
import {
  addAltRiotAccount,
  claimRiotName,
  hasLinkedRiotAccount,
  linkedPuuidsFor,
  linkedRiotAccountsFor,
  linkPrimaryRiotAccount,
  listProfileRiotAccounts,
  loadAltAccounts,
  loadRiotLinks,
  removeAltRiotAccount,
  RiotAccountError,
  riotIdOwnedByOther,
  riotNameOwnedByOther,
  setStatsNameAlias,
  STATS_ALIAS_LABEL,
  statsNameAlias,
  syncPrimaryRiotName,
  upsertPrimaryRiotAccount,
} from './riot-accounts'

const lookup = vi.mocked(fetchAccount)
const A = 'profile-a'
const B = 'profile-b'

type Lookup = Awaited<ReturnType<typeof fetchAccount>>
const riotAccount = (puuid: string | null, name = 'Rize', tag = 'NA1') =>
  ({ puuid, name, tag }) as unknown as Lookup

/** A Riot account row. `day` orders created_at, so tests control list order. */
function account(day: number, over: Row): Row {
  return {
    id: `acc-${day}-${over.riot_name ?? 'x'}`,
    profile_id: null,
    riot_tag: 'NA1',
    puuid: null,
    is_primary: false,
    status: 'approved',
    created_at: `2026-01-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    ...over,
  }
}

const mine = (profileId: string) =>
  rowsOf('riot_accounts').filter((r) => r.profile_id === profileId)
const named = (table: string, id: string) => rowsOf(table).find((r) => r.id === id)

beforeEach(() => {
  resetFakeDb({
    profiles: [
      { id: A, display_name: 'Alice' },
      { id: B, display_name: 'Bob' },
    ],
    riot_accounts: [],
  })
  lookup.mockReset()
})

describe('upsertPrimaryRiotAccount', () => {
  it('inserts an approved, verified primary when Riot knows the Riot ID', async () => {
    lookup.mockResolvedValue(riotAccount('p-rize'))

    const out = await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(out).toEqual({ puuid: 'p-rize' })
    const [row] = mine(A)
    expect(mine(A)).toHaveLength(1)
    expect(row).toMatchObject({
      riot_name: 'Rize',
      riot_tag: 'NA1',
      puuid: 'p-rize',
      is_primary: true,
      status: 'approved',
    })
    expect(row?.verified_at).toEqual(expect.any(String))
  })

  it('still saves the primary when the Riot lookup fails, without a PUUID', async () => {
    lookup.mockRejectedValue(new Error('Riot is down'))

    const out = await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(out).toEqual({ puuid: null })
    expect(mine(A)).toEqual([
      expect.objectContaining({
        riot_name: 'Rize',
        puuid: null,
        verified_at: null,
        is_primary: true,
      }),
    ])
  })

  it('stores a blank tag as no tag', async () => {
    lookup.mockResolvedValue(riotAccount('p1'))

    await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: '   ' })

    expect(mine(A)[0]?.riot_tag).toBeNull()
  })

  it('updates the existing primary in place rather than adding a second one', async () => {
    resetFakeDb({
      profiles: [{ id: A, display_name: 'Alice' }],
      riot_accounts: [
        account(1, {
          id: 'pri',
          profile_id: A,
          riot_name: 'OldName',
          riot_tag: 'NA1',
          is_primary: true,
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount(null))

    await upsertPrimaryRiotAccount({ profileId: A, riotName: 'NewName', riotTag: 'NA1' })

    expect(mine(A)).toEqual([expect.objectContaining({ id: 'pri', riot_name: 'NewName' })])
  })

  it('claims an unowned account that already holds the PUUID as the primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'seen',
          riot_name: 'Rize',
          riot_tag: 'NA1',
          puuid: 'p1',
          status: 'pending',
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    const out = await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(out).toEqual({ puuid: 'p1' })
    expect(rowsOf('riot_accounts')).toHaveLength(1)
    expect(named('riot_accounts', 'seen')).toMatchObject({
      profile_id: A,
      is_primary: true,
      status: 'approved',
      verified_at: expect.any(String),
      // Claimed from the unowned pool, so it is marked as linked.
      linked_at: expect.any(String),
    })
  })

  it('demotes the old primary to an alt, and deletes it when it was only a name placeholder', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'old',
          profile_id: A,
          riot_name: 'Rize',
          riot_tag: null,
          is_primary: true,
        }),
        account(2, { id: 'seen', riot_name: 'Rize', puuid: 'p1', status: 'pending' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(named('riot_accounts', 'old')).toBeUndefined()
    expect(named('riot_accounts', 'seen')).toMatchObject({ profile_id: A, is_primary: true })
  })

  it('keeps an old primary that has a PUUID, as an alt', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'old',
          profile_id: A,
          riot_name: 'Main',
          puuid: 'p-old',
          is_primary: true,
        }),
        account(2, { id: 'seen', riot_name: 'Rize', puuid: 'p1', status: 'pending' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(named('riot_accounts', 'old')).toMatchObject({ profile_id: A, is_primary: false })
    expect(named('riot_accounts', 'seen')).toMatchObject({ profile_id: A, is_primary: true })
  })

  it('keeps a placeholder primary whose name differs from the new one', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'old',
          profile_id: A,
          riot_name: 'Something',
          riot_tag: null,
          is_primary: true,
        }),
        account(2, { id: 'seen', riot_name: 'Rize', puuid: 'p1', status: 'pending' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(named('riot_accounts', 'old')).toMatchObject({ profile_id: A, is_primary: false })
  })

  it('claims a PUUID already on the player’s own alt, demoting the old primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'main', profile_id: A, riot_name: 'Main', puuid: null, is_primary: true }),
        account(2, { id: 'alt', profile_id: A, riot_name: 'Rize', puuid: 'p1' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    const out = await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(out).toEqual({ puuid: 'p1' })
    expect(mine(A)).toHaveLength(2)
    expect(named('riot_accounts', 'alt')).toMatchObject({ is_primary: true, status: 'approved' })
    expect(named('riot_accounts', 'main')).toMatchObject({ is_primary: false })
  })

  it('leaves a PUUID owned by another player out, and writes the primary without it', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'bob', profile_id: B, riot_name: 'Bobby', riot_tag: 'EU1', puuid: 'p1' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))

    const out = await upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(out).toEqual({ puuid: null })
    expect(mine(A)).toEqual([
      expect.objectContaining({
        riot_name: 'Rize',
        puuid: null,
        verified_at: null,
        is_primary: true,
      }),
    ])
    expect(named('riot_accounts', 'bob')).toMatchObject({ profile_id: B, puuid: 'p1' })
  })

  it('fails with a 409 when the claimed account cannot be updated', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'seen', riot_name: 'Rize', puuid: 'p1', status: 'pending' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1'))
    failWrites('riot_accounts', 'update')

    const err = await upsertPrimaryRiotAccount({
      profileId: A,
      riotName: 'Rize',
      riotTag: 'NA1',
    }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(RiotAccountError)
    expect(err).toMatchObject({ status: 409 })
    expect(named('riot_accounts', 'seen')).toMatchObject({ profile_id: null })
  })

  it('throws when the primary cannot be saved', async () => {
    lookup.mockResolvedValue(riotAccount(null))
    failWrites('riot_accounts', 'insert')

    await expect(
      upsertPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })
    ).rejects.toThrow('Failed to save primary Riot account')
  })
})

describe('linkPrimaryRiotAccount', () => {
  it('links the Riot ID as an approved primary, in Riot’s name and an upper-case tag', async () => {
    lookup.mockResolvedValue(riotAccount('p1', 'RizeMain', 'na1'))

    const out = await linkPrimaryRiotAccount({ profileId: A, riotName: 'rize', riotTag: 'NA1' })

    expect(out).toEqual({ riotName: 'RizeMain', riotTag: 'NA1', puuid: 'p1' })
    expect(mine(A)).toEqual([
      expect.objectContaining({
        riot_name: 'RizeMain',
        riot_tag: 'NA1',
        puuid: 'p1',
        is_primary: true,
        status: 'approved',
        verified_at: expect.any(String),
      }),
    ])
  })

  it('falls back to the typed name and tag when Riot returns neither', async () => {
    lookup.mockResolvedValue(riotAccount('p1', '', ''))

    const out = await linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'na1' })

    expect(out).toEqual({ riotName: 'Rize', riotTag: 'NA1', puuid: 'p1' })
  })

  it('refuses a Riot ID Riot rejects, with Riot’s status, and writes nothing', async () => {
    lookup.mockRejectedValue(new RiotLookupError(404, 'No such account'))
    const before = rowsOf('riot_accounts')

    const err = await linkPrimaryRiotAccount({
      profileId: A,
      riotName: 'Ghost',
      riotTag: 'NA1',
    }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(RiotAccountError)
    expect(err).toMatchObject({ status: 404, message: 'No such account' })
    expect(rowsOf('riot_accounts')).toEqual(before)
  })

  it('rethrows an unexpected lookup failure as is, not as a refusal', async () => {
    lookup.mockRejectedValue(new Error('socket hang up'))

    const err = await linkPrimaryRiotAccount({
      profileId: A,
      riotName: 'Rize',
      riotTag: 'NA1',
    }).catch((e: unknown) => e)

    expect(err).toBeInstanceOf(Error)
    expect(err).not.toBeInstanceOf(RiotAccountError)
    expect((err as Error).message).toBe('socket hang up')
  })

  it('refuses with a 502 when Riot returns an account without a PUUID', async () => {
    lookup.mockResolvedValue(riotAccount(null))

    await expect(
      linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })
    ).rejects.toMatchObject({ status: 502 })
    expect(mine(A)).toHaveLength(0)
  })

  it('refuses a Riot ID another player already owns, writing nothing', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'bob', profile_id: B, riot_name: 'rize', riot_tag: 'NA1', puuid: 'p-b' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1', 'Rize', 'NA1'))
    const before = rowsOf('riot_accounts')

    await expect(
      linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })
    ).rejects.toThrow('That Riot ID is already linked to another account.')
    expect(rowsOf('riot_accounts')).toEqual(before)
  })

  it('refuses a PUUID another player owns, even under a different name', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'bob', profile_id: B, riot_name: 'Bobby', riot_tag: 'EU1', puuid: 'p1' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1', 'Rize', 'NA1'))

    const err = await linkPrimaryRiotAccount({
      profileId: A,
      riotName: 'Rize',
      riotTag: 'NA1',
    }).catch((e: unknown) => e)

    expect(err).toMatchObject({
      status: 409,
      message: 'That Riot account is already linked to another player.',
    })
    expect(rowsOf('riot_accounts')).toHaveLength(1)
  })

  it('ignores an unowned account that carries the same Riot ID', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'ghost',
          profile_id: null,
          riot_name: 'Rize',
          riot_tag: 'NA1',
          puuid: null,
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1', 'Rize', 'NA1'))

    await expect(
      linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })
    ).resolves.toEqual({ riotName: 'Rize', riotTag: 'NA1', puuid: 'p1' })
    expect(mine(A)).toHaveLength(1)
  })

  it('moves an unowned account that holds the PUUID onto the player as primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'seen',
          riot_name: 'Rize',
          riot_tag: 'NA1',
          puuid: 'p1',
          status: 'pending',
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p1', 'Rize', 'NA1'))

    await linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(rowsOf('riot_accounts')).toHaveLength(1)
    expect(named('riot_accounts', 'seen')).toMatchObject({
      profile_id: A,
      is_primary: true,
      status: 'approved',
      linked_at: expect.any(String),
    })
  })

  it('replaces the existing primary in place when the PUUID is new to the database', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'pri',
          profile_id: A,
          riot_name: 'Old',
          riot_tag: null,
          is_primary: true,
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p2', 'Rize', 'NA1'))

    await linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })

    expect(mine(A)).toEqual([
      expect.objectContaining({
        id: 'pri',
        riot_name: 'Rize',
        riot_tag: 'NA1',
        puuid: 'p2',
        is_primary: true,
      }),
    ])
  })

  it('throws a 409 when the primary cannot be written', async () => {
    lookup.mockResolvedValue(riotAccount('p1', 'Rize', 'NA1'))
    failWrites('riot_accounts', 'insert')

    await expect(
      linkPrimaryRiotAccount({ profileId: A, riotName: 'Rize', riotTag: 'NA1' })
    ).rejects.toMatchObject({
      status: 409,
      message: 'That Riot account is already linked to an account.',
    })
  })
})

describe('addAltRiotAccount', () => {
  it('adds a pending alt with its PUUID, label and a verification time', async () => {
    lookup.mockResolvedValue(riotAccount('p-alt', 'Smurf', 'NA2'))

    const alt = await addAltRiotAccount({
      profileId: A,
      riotName: 'Smurf',
      riotTag: 'NA2',
      label: 'Smurf',
    })

    expect(alt).toMatchObject({
      riot_name: 'Smurf',
      riot_tag: 'NA2',
      riot_puuid: 'p-alt',
      is_primary: false,
      status: 'pending',
      label: 'Smurf',
      verified_at: expect.any(String),
    })
    expect(mine(A)).toHaveLength(1)
  })

  it('adds an alt Riot cannot verify as pending, with no PUUID or verification time', async () => {
    lookup.mockResolvedValue(riotAccount(null, 'Smurf', 'NA2'))

    const alt = await addAltRiotAccount({ profileId: A, riotName: 'Smurf', riotTag: 'NA2' })

    expect(alt).toMatchObject({
      riot_puuid: null,
      verified_at: null,
      status: 'pending',
      label: null,
    })
  })

  it('refuses with Riot’s status when the lookup is rejected', async () => {
    lookup.mockRejectedValue(new RiotLookupError(404, 'No such account'))

    await expect(
      addAltRiotAccount({ profileId: A, riotName: 'Ghost', riotTag: 'NA9' })
    ).rejects.toMatchObject({ status: 404, message: 'No such account' })
    expect(rowsOf('riot_accounts')).toHaveLength(0)
  })

  it('refuses a Riot ID another player holds, matching the name without regard to case', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'bob', profile_id: B, riot_name: 'smurf', riot_tag: 'NA2', puuid: 'p-b' }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p-new', 'Smurf', 'NA2'))

    await expect(
      addAltRiotAccount({ profileId: A, riotName: 'Smurf', riotTag: 'NA2' })
    ).rejects.toThrow('That Riot ID is already linked to another account.')
    expect(mine(A)).toHaveLength(0)
  })

  it('refuses a PUUID another player owns, under a different name', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'bob',
          profile_id: B,
          riot_name: 'Other',
          riot_tag: 'EU1',
          puuid: 'p-alt',
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p-alt', 'Smurf', 'NA2'))

    await expect(
      addAltRiotAccount({ profileId: A, riotName: 'Smurf', riotTag: 'NA2' })
    ).rejects.toThrow('That Riot account is already linked to another player.')
    expect(rowsOf('riot_accounts')).toHaveLength(1)
  })

  it('renames the player’s own account when Riot reports a new name for its PUUID', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'own',
          profile_id: A,
          riot_name: 'OldName',
          riot_tag: 'NA1',
          puuid: 'p-x',
          label: 'Smurf',
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p-x', 'NewName', 'NA1'))

    const alt = await addAltRiotAccount({ profileId: A, riotName: 'NewName', riotTag: 'NA1' })

    expect(alt).toMatchObject({ id: 'own', riot_name: 'NewName', status: 'approved' })
    expect(mine(A)).toHaveLength(1)
  })

  it('claims an unowned account with the PUUID in place, keeping its id and marking it pending', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'seen',
          riot_name: 'Ghost',
          riot_tag: 'NA3',
          puuid: 'p-seen',
          status: 'rejected',
        }),
      ],
    })
    lookup.mockResolvedValue(riotAccount('p-seen', 'Real', 'NA3'))

    const alt = await addAltRiotAccount({
      profileId: A,
      riotName: 'Real',
      riotTag: 'NA3',
      label: 'Second',
    })

    expect(alt).toMatchObject({ id: 'seen', riot_name: 'Real', status: 'pending', label: 'Second' })
    expect(rowsOf('riot_accounts')).toHaveLength(1)
    expect(named('riot_accounts', 'seen')).toMatchObject({ profile_id: A, is_primary: false })
  })

  it('throws a 409 when the new alt cannot be inserted', async () => {
    lookup.mockResolvedValue(riotAccount('p-new', 'Smurf', 'NA2'))
    failWrites('riot_accounts', 'insert')

    await expect(
      addAltRiotAccount({ profileId: A, riotName: 'Smurf', riotTag: 'NA2' })
    ).rejects.toMatchObject({ status: 409 })
  })
})

describe('syncPrimaryRiotName', () => {
  it('renames the primary, keeping its tag and PUUID', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'pri',
          profile_id: A,
          riot_name: 'Old',
          riot_tag: 'NA1',
          puuid: 'p1',
          is_primary: true,
        }),
      ],
    })

    await syncPrimaryRiotName(A, 'NewName')

    expect(mine(A)).toEqual([
      expect.objectContaining({ id: 'pri', riot_name: 'NewName', riot_tag: 'NA1', puuid: 'p1' }),
    ])
  })

  it('creates an approved, tagless primary when the player has none', async () => {
    await syncPrimaryRiotName(A, 'Fresh')

    expect(mine(A)).toEqual([
      expect.objectContaining({
        riot_name: 'Fresh',
        riot_tag: null,
        puuid: null,
        is_primary: true,
        status: 'approved',
      }),
    ])
  })

  it('throws when the primary cannot be saved', async () => {
    failWrites('riot_accounts', 'insert')
    await expect(syncPrimaryRiotName(A, 'Fresh')).rejects.toThrow(
      'Failed to save primary Riot account name'
    )
  })
})

describe('claimRiotName', () => {
  it('makes the name the primary when the player has none', async () => {
    await claimRiotName(A, 'Rize')

    expect(mine(A)).toEqual([
      expect.objectContaining({
        riot_name: 'Rize',
        riot_tag: null,
        is_primary: true,
        status: 'approved',
      }),
    ])
  })

  it('adds a second name as an approved alias with its label, leaving the primary alone', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'main', profile_id: A, riot_name: 'Main', puuid: 'p1', is_primary: true }),
      ],
    })

    await claimRiotName(A, 'Alias', STATS_ALIAS_LABEL)

    expect(named('riot_accounts', 'main')).toMatchObject({ riot_name: 'Main', is_primary: true })
    const alias = mine(A).find((r) => r.riot_name === 'Alias')
    expect(alias).toMatchObject({ is_primary: false, status: 'approved', label: STATS_ALIAS_LABEL })
  })

  it('skips a name the player already has, ignoring case', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'main',
          profile_id: A,
          riot_name: 'Main',
          riot_tag: 'NA1',
          is_primary: true,
        }),
      ],
    })

    await claimRiotName(A, 'MAIN')

    expect(mine(A)).toHaveLength(1)
  })

  it('throws when the alias cannot be saved', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'main', profile_id: A, riot_name: 'Main', is_primary: true }),
      ],
    })
    failWrites('riot_accounts', 'insert')

    await expect(claimRiotName(A, 'Alias')).rejects.toThrow('Failed to save Riot name')
  })
})

describe('stats name alias', () => {
  const primary = account(1, {
    id: 'main',
    profile_id: A,
    riot_name: 'Main',
    puuid: 'p1',
    is_primary: true,
  })

  it('replaces the alias: the old one is removed and the new one stored', async () => {
    resetFakeDb({
      riot_accounts: [
        primary,
        account(2, {
          id: 'old',
          profile_id: A,
          riot_name: 'OldAlias',
          riot_tag: null,
          label: STATS_ALIAS_LABEL,
        }),
      ],
    })

    await setStatsNameAlias(A, 'NewAlias')

    expect(named('riot_accounts', 'old')).toBeUndefined()
    expect(await statsNameAlias(A)).toBe('NewAlias')
    expect(named('riot_accounts', 'main')).toMatchObject({ is_primary: true })
  })

  it('removing the alias keeps the labelled accounts that have a PUUID and the primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'main',
          profile_id: A,
          riot_name: 'Main',
          riot_tag: null,
          is_primary: true,
          label: STATS_ALIAS_LABEL,
        }),
        account(2, {
          id: 'old',
          profile_id: A,
          riot_name: 'OldAlias',
          riot_tag: null,
          label: STATS_ALIAS_LABEL,
        }),
        account(3, {
          id: 'alt',
          profile_id: A,
          riot_name: 'Smurf',
          riot_tag: 'NA2',
          puuid: 'p-s',
          label: STATS_ALIAS_LABEL,
        }),
      ],
    })

    await setStatsNameAlias(A, null)

    expect(named('riot_accounts', 'old')).toBeUndefined()
    expect(named('riot_accounts', 'alt')).toBeDefined()
    expect(named('riot_accounts', 'main')).toBeDefined()
  })

  it('throws, and adds nothing, when the old alias cannot be cleared', async () => {
    resetFakeDb({ riot_accounts: [primary] })
    failWrites('riot_accounts', 'delete')

    await expect(setStatsNameAlias(A, 'NewAlias')).rejects.toThrow(
      'Failed to clear stats name alias'
    )
    expect(mine(A)).toHaveLength(1)
  })
})

describe('removeAltRiotAccount', () => {
  it('removes one of the player’s own alts', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'main', profile_id: A, riot_name: 'Main', is_primary: true }),
        account(2, { id: 'alt', profile_id: A, riot_name: 'Smurf', riot_tag: 'NA2' }),
      ],
    })

    await removeAltRiotAccount('alt', A)

    expect(named('riot_accounts', 'alt')).toBeUndefined()
    expect(named('riot_accounts', 'main')).toBeDefined()
  })

  it('will not remove another player’s account, or the player’s own primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'main', profile_id: A, riot_name: 'Main', is_primary: true }),
        account(2, { id: 'bob-alt', profile_id: B, riot_name: 'Bobby', riot_tag: 'EU1' }),
      ],
    })

    await removeAltRiotAccount('bob-alt', A)
    await removeAltRiotAccount('main', A)

    expect(named('riot_accounts', 'bob-alt')).toBeDefined()
    expect(named('riot_accounts', 'main')).toBeDefined()
  })

  it('throws when the delete fails', async () => {
    failWrites('riot_accounts', 'delete')
    await expect(removeAltRiotAccount('x', A)).rejects.toThrow('Failed to remove Riot account')
  })
})

describe('ownership checks', () => {
  beforeEach(() => {
    resetFakeDb({
      riot_accounts: [
        account(1, { id: 'a', profile_id: A, riot_name: 'Rize', riot_tag: 'NA1', puuid: 'p-a' }),
        account(2, { id: 'b', profile_id: B, riot_name: 'Bobby', riot_tag: 'EU1', puuid: 'p-b' }),
        account(3, { id: 'ghost', profile_id: null, riot_name: 'Ghost', riot_tag: 'NA3' }),
      ],
    })
  })

  it('riotIdOwnedByOther is true only for another profile’s Riot ID, case-insensitively', async () => {
    expect(await riotIdOwnedByOther('rize', 'na1', B)).toBe(true)
    expect(await riotIdOwnedByOther('Rize', 'NA1', A)).toBe(false)
    expect(await riotIdOwnedByOther('Ghost', 'NA3', B)).toBe(false)
  })

  it('riotNameOwnedByOther ignores the tag, the own profile and unowned accounts', async () => {
    expect(await riotNameOwnedByOther('rize', B)).toBe(true)
    expect(await riotNameOwnedByOther('rize', A)).toBe(false)
    expect(await riotNameOwnedByOther('Ghost', B)).toBe(false)
  })
})

describe('reads that decide which account a profile is linked by', () => {
  it('listProfileRiotAccounts drops accounts with no PUUID or tag, and marks admin-linked ones', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'main',
          profile_id: A,
          riot_name: 'Main',
          riot_tag: 'NA1',
          puuid: 'p1',
          is_primary: true,
        }),
        account(2, { id: 'bare', profile_id: A, riot_name: 'Bare', riot_tag: null, puuid: 'p2' }),
        account(3, {
          id: 'unverified',
          profile_id: A,
          riot_name: 'Unv',
          riot_tag: 'NA1',
          puuid: null,
        }),
        account(4, {
          id: 'linked',
          profile_id: A,
          riot_name: 'Linked',
          riot_tag: 'NA2',
          puuid: 'p3',
          linked_at: '2026-02-01T00:00:00.000Z',
        }),
      ],
    })

    const list = await listProfileRiotAccounts(A)

    expect(list.map((a) => [a.riot_name, a.source])).toEqual([
      ['Main', 'account'],
      ['Linked', 'identity'],
    ])
  })

  it('when the declared primary is filtered out, the earliest approved link stands in as primary', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'ghost',
          profile_id: A,
          riot_name: 'Ghost',
          riot_tag: 'NA1',
          puuid: null,
          is_primary: true,
        }),
        account(2, {
          id: 'pending',
          profile_id: A,
          riot_name: 'Pending',
          riot_tag: 'NA4',
          puuid: 'p4',
          status: 'pending',
        }),
        account(3, {
          id: 'second',
          profile_id: A,
          riot_name: 'Second',
          riot_tag: 'NA2',
          puuid: 'p2',
        }),
        account(4, {
          id: 'third',
          profile_id: A,
          riot_name: 'Third',
          riot_tag: 'NA3',
          puuid: 'p3',
        }),
      ],
    })

    const list = await listProfileRiotAccounts(A)

    // Pending accounts are listed too; only the stand-in primary is approved.
    expect(list.map((a) => [a.riot_name, a.is_primary])).toEqual([
      ['Pending', false],
      ['Second', true],
      ['Third', false],
    ])
  })

  it('the primary Riot ID is the link; other approved PUUID accounts follow, oldest first', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'pending',
          profile_id: A,
          riot_name: 'Pend',
          riot_tag: 'NA4',
          puuid: 'p4',
          status: 'pending',
        }),
        account(2, { id: 'alt', profile_id: A, riot_name: 'Alt', riot_tag: 'NA2', puuid: 'p-alt' }),
        account(3, {
          id: 'main',
          profile_id: A,
          riot_name: 'Main',
          riot_tag: 'NA1',
          puuid: 'p-main',
          is_primary: true,
        }),
      ],
    })

    const links = await loadRiotLinks([A])
    expect(links.get(A)?.riotId).toBe('Main#NA1')
    expect((await linkedRiotAccountsFor([A])).get(A)?.map((l) => l.riotId)).toEqual([
      'Main#NA1',
      'Alt#NA2',
    ])
  })

  it('a profile whose only account has no PUUID has no link', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'main',
          profile_id: B,
          riot_name: 'Bob',
          riot_tag: null,
          puuid: null,
          is_primary: true,
        }),
      ],
    })

    expect(await hasLinkedRiotAccount(B)).toBe(false)
    expect((await linkedPuuidsFor([B])).has(B)).toBe(false)
  })

  it('finds a link for a profile far down a long id list', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `p-${i}`)
    resetFakeDb({
      riot_accounts: ids.map((id, i) =>
        account(1, {
          id: `acc-${i}`,
          profile_id: id,
          riot_name: `n${i}`,
          puuid: `pu-${i}`,
          is_primary: true,
        })
      ),
    })

    const puuids = await linkedPuuidsFor(ids)

    expect(puuids.size).toBe(120)
    expect(puuids.get('p-119')).toBe('pu-119')
  })

  it('reads every page of links past the 1000-row cap', async () => {
    const rows = Array.from({ length: 1005 }, (_, i) =>
      account(1, {
        id: `acc-${i}`,
        profile_id: `p-${i}`,
        riot_name: `n${i}`,
        puuid: `pu-${i}`,
        is_primary: true,
      })
    )
    resetFakeDb({ riot_accounts: rows })

    expect((await linkedRiotAccountsFor()).size).toBe(1005)
  })

  it('loadAltAccounts lists other accounts oldest first, without rejected alts, bare aliases or the link itself', async () => {
    resetFakeDb({
      riot_accounts: [
        account(1, {
          id: 'main',
          profile_id: A,
          riot_name: 'Main',
          riot_tag: 'NA1',
          puuid: 'p-main',
          is_primary: true,
        }),
        account(2, { id: 'old', profile_id: A, riot_name: 'Old', riot_tag: 'NA1', puuid: 'p-old' }),
        account(3, {
          id: 'rej',
          profile_id: A,
          riot_name: 'Rej',
          riot_tag: 'NA7',
          puuid: 'p-rej',
          status: 'rejected',
        }),
        account(4, { id: 'bare', profile_id: A, riot_name: 'Bare', riot_tag: null, puuid: null }),
        account(5, {
          id: 'pend',
          profile_id: A,
          riot_name: 'Pend',
          riot_tag: 'NA4',
          puuid: 'p-pend',
          status: 'pending',
        }),
        account(6, {
          id: 'named',
          profile_id: A,
          riot_name: 'Named',
          riot_tag: 'NA5',
          puuid: null,
        }),
      ],
    })

    const alts = (await loadAltAccounts([A])).get(A) ?? []

    expect(alts.map((a) => [a.riotId, a.status])).toEqual([
      ['Old#NA1', 'approved'],
      ['Pend#NA4', 'pending'],
      ['Named#NA5', 'approved'],
    ])
  })
})
