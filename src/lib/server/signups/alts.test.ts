import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', async () => ({
  supabaseAdmin: (await import('#lib/server/players/fake-supabase.ts')).supabaseAdmin,
}))
vi.mock('#lib/server/riot/henrik.ts', () => {
  class RiotLookupError extends Error {
    status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  }
  return { RiotLookupError, fetchAccount: vi.fn() }
})

import { fetchAccount, RiotLookupError } from '#lib/server/riot/henrik.ts'
import { resetFakeDb, rowsOf } from '#lib/server/players/fake-supabase.ts'
import { addAltsFromTrackerLinks } from './alts'

type Account = Awaited<ReturnType<typeof fetchAccount>>
const lookup = vi.mocked(fetchAccount)
const links = (...names: string[]) =>
  names.map((name) => ({
    url: `https://tracker.gg/valorant/profile/riot/${name}%23NA1/overview`,
  }))
const add = (...names: string[]) =>
  addAltsFromTrackerLinks(
    { profileId: 'p1', seasonId: 's1' },
    { riotName: 'Main', riotTag: 'NA1' },
    links(...names)
  )

beforeEach(() => {
  resetFakeDb()
  lookup.mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('addAltsFromTrackerLinks', () => {
  it('looks every account up at the same time', async () => {
    const answers: Array<() => void> = []
    lookup.mockImplementation(
      (name) =>
        new Promise((resolve) =>
          answers.push(() => resolve({ puuid: `id-${name}`, name, tag: 'NA1' } as Account))
        )
    )
    const adding = add('One', 'Two', 'Three')
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(3))
    // Answers in any order; the accounts are still saved in the order given.
    for (const answer of answers.reverse()) answer()
    expect(await adding).toEqual([])
    expect(rowsOf('riot_accounts').map((r) => r.puuid)).toEqual(['id-One', 'id-Two', 'id-Three'])
  })

  it('saves the rest when one lookup fails', async () => {
    lookup.mockImplementation(async (name) => {
      if (name === 'Gone') throw new RiotLookupError(503, 'down')
      return { puuid: `id-${name}`, name, tag: 'NA1' } as Account
    })
    const failed = await add('Gone', 'Two')
    expect(failed).toMatchObject([{ riotId: 'Gone#NA1', notFound: false }])
    expect(rowsOf('riot_accounts').map((r) => r.riot_name)).toEqual(['Two'])
  })

  it('keeps one account when two links are the same player renamed', async () => {
    lookup.mockResolvedValue({ puuid: 'same', name: 'New', tag: 'NA1' } as Account)
    expect(await add('Old', 'New')).toEqual([])
    expect(rowsOf('riot_accounts').map((r) => r.riot_name)).toEqual(['New'])
  })
})
