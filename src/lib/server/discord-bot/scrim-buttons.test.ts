import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))

const m = vi.hoisted(() => ({
  profile: null as { id: string; role: string } | null,
  side: null as { column: string; id: string; profileId: string } | null,
  result: { ok: true } as Record<string, unknown>,
  makeMove: vi.fn(),
  sideForProfile: vi.fn(),
  kickScrimSync: vi.fn(),
}))

vi.mock('$lib/supabase/admin', () => {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({ data: m.profile, error: null }),
  }
  return { supabaseAdmin: { from: () => q } }
})
vi.mock('$lib/server/scrims/sides', () => ({ sideForProfile: m.sideForProfile }))
vi.mock('$lib/server/scrims/moves', () => ({ makeMove: m.makeMove }))
vi.mock('$lib/server/scrims/store', () => ({ requestIdOfOffer: async () => 'req-1' }))
vi.mock('$lib/server/scrims/discord', () => ({ kickScrimSync: m.kickScrimSync }))

import { handleInteraction } from './interactions'

const OFFER = '11111111-2222-3333-4444-555555555555'
const click = (action: string) =>
  handleInteraction(
    {
      type: 3,
      data: { custom_id: `scrim:${action}:${OFFER}` },
      member: { user: { id: 'discord-1' } },
    } as Parameters<typeof handleInteraction>[0],
    'https://rivals.example'
  )

beforeEach(() => {
  m.profile = { id: 'p-1', role: 'member' }
  m.side = { column: 'profile_id', id: 'p-1', profileId: 'p-1' }
  m.result = { ok: true }
  m.makeMove.mockReset().mockImplementation(async () => m.result)
  m.sideForProfile.mockReset().mockImplementation(async () => m.side)
  m.kickScrimSync.mockReset()
})

describe('scrim thread buttons', () => {
  it('asks someone with no linked account to sign in with Discord, and moves nothing', async () => {
    m.profile = null
    const res = await click('accept')
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('Sign in to the site with Discord')
    expect(m.makeMove).not.toHaveBeenCalled()
  })

  it('refuses a restricted account', async () => {
    m.side = null
    const res = await click('accept')
    expect(String(res.data?.content)).toContain('restricted')
    expect(m.makeMove).not.toHaveBeenCalled()
  })

  it('accepts as the clicker’s side, then wakes the sync to update the thread', async () => {
    const res = await click('accept')
    expect(m.sideForProfile).toHaveBeenCalledWith({ id: 'p-1', role: 'member' })
    expect(m.makeMove).toHaveBeenCalledWith(m.side, { kind: 'accept', offerId: OFFER })
    expect(m.kickScrimSync).toHaveBeenCalledWith('https://rivals.example')
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('Accepted')
  })

  it('maps Withdraw to withdrawing the offer', async () => {
    await click('withdraw')
    expect(m.makeMove).toHaveBeenCalledWith(m.side, { kind: 'withdrawOffer', offerId: OFFER })
  })

  it('cancels only the booking this offer made', async () => {
    await click('cancel')
    expect(m.makeMove).toHaveBeenCalledWith(m.side, {
      kind: 'cancel',
      requestId: 'req-1',
      offerId: OFFER,
    })
  })

  it('tells the wrong side who may answer, and leaves the thread alone', async () => {
    m.result = { ok: false, reason: 'forbidden', status: 404, message: 'not found' }
    const res = await click('decline')
    expect(String(res.data?.content)).toBe(
      'Only the side that posted the request can answer this offer.'
    )
    expect(m.kickScrimSync).not.toHaveBeenCalled()
  })

  it('passes other refusals through', async () => {
    m.result = { ok: false, reason: 'elapsed', status: 409, message: 'That time has passed.' }
    expect(String((await click('accept')).data?.content)).toBe('That time has passed.')
  })

  it('rejects a malformed scrim button', async () => {
    const res = await handleInteraction(
      { type: 3, data: { custom_id: 'scrim:delete:x' } } as Parameters<typeof handleInteraction>[0],
      'https://rivals.example'
    )
    expect(String(res.data?.content)).toContain('isn’t supported')
    expect(m.makeMove).not.toHaveBeenCalled()
  })
})
