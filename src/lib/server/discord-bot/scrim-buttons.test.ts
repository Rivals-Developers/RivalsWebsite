import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))

const m = vi.hoisted(() => ({
  profile: null as { id: string; role: string } | null,
  side: null as { column: string; id: string; profileId: string } | null,
  result: { ok: true } as Record<string, unknown>,
  makeMove: vi.fn(),
  sideForProfile: vi.fn(),
  kickScrimSync: vi.fn(),
  modRoles: [] as string[],
  rateLimit: vi.fn(),
}))

vi.mock('#lib/supabase/admin.ts', () => {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({ data: m.profile, error: null }),
  }
  return { supabaseAdmin: { from: () => q } }
})
vi.mock('#lib/server/scrims/sides.ts', () => ({ sideForProfile: m.sideForProfile }))
vi.mock('#lib/server/scrims/moves.ts', () => ({ makeMove: m.makeMove }))
vi.mock('#lib/server/scrims/store.ts', () => ({ requestIdOfOffer: async () => 'req-1' }))
vi.mock('#lib/server/scrims/discord.ts', () => ({
  kickScrimSync: m.kickScrimSync,
  scrimModRoleIds: () => m.modRoles,
}))
vi.mock('#lib/server/rate-limit.ts', () => ({ enforceRateLimit: m.rateLimit }))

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
  m.modRoles = []
  m.rateLimit.mockReset().mockResolvedValue(undefined)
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

describe('Call a mod', () => {
  it('pings the mod roles into the thread, naming but not pinging the caller', async () => {
    m.modRoles = ['123456789012345678', '223456789012345678']
    const res = await click('mod')
    expect(res.data?.flags).toBeUndefined()
    expect(String(res.data?.content)).toContain('<@&123456789012345678> <@&223456789012345678>')
    expect(String(res.data?.content)).toContain('<@discord-1> asked for a moderator')
    expect(res.data?.allowed_mentions).toEqual({
      parse: [],
      roles: ['123456789012345678', '223456789012345678'],
    })
    expect(m.rateLimit).toHaveBeenCalledWith(
      `scrim-mod:${OFFER}`,
      expect.objectContaining({ limit: 1 })
    )
    expect(m.makeMove).not.toHaveBeenCalled()
  })

  it('answers privately when a mod was already called recently', async () => {
    m.modRoles = ['123456789012345678']
    const { error } = await import('@sveltejs/kit')
    m.rateLimit.mockImplementation(async () => {
      throw error(429, 'Too many')
    })
    const res = await click('mod')
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('already called')
  })

  it('says so privately when no mod role is set up', async () => {
    const res = await click('mod')
    expect(res.data?.flags).toBe(64)
    expect(String(res.data?.content)).toContain('No moderator role')
  })
})
