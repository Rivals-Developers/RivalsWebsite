import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/server/env.ts', () => ({ env: {} }))

import { fetchAccount, fetchRankByPuuid } from './henrik'

function respond404(code: number) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ errors: [{ code, status: 404 }] }, { status: 404 }))
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('fetchAccount', () => {
  it('says a Riot ID nobody has was not found', async () => {
    respond404(22)
    await expect(fetchAccount('Nobody', 'NA1')).rejects.toMatchObject({
      status: 404,
      message: 'No Riot account found with that name and tag.',
    })
  })

  it('asks for a match when the account exists but has no recent ones', async () => {
    respond404(24)
    await expect(fetchAccount('Idle', 'NA1')).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('Play a match on it'),
    })
  })
})

describe('fetchRankByPuuid', () => {
  it('treats an account with no recent matches as unranked', async () => {
    respond404(24)
    await expect(fetchRankByPuuid('idle-puuid')).resolves.toMatchObject({ rank: null })
  })
})
