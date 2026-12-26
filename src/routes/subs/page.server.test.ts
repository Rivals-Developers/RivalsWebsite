import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  profile: { id: 'me', role: 'user' },
  side: null as null | { column: string; id: string; profileId: string },
  upsert: vi.fn(),
  removed: vi.fn(),
  list: vi.fn(),
  roster: vi.fn(),
  signed: new Map<string, string>(),
  asked: vi.fn(),
  ask: vi.fn(),
}))

vi.mock('#lib/server/auth/profile.ts', async () => {
  const { error } = await import('@sveltejs/kit')
  const isRestrictedRole = (role: string) => role === 'banned' || role === 'restricted'
  return {
    isRestrictedRole,
    requireProfile: async (user: unknown) => {
      if (!user) throw error(401, 'Unauthorized')
      return h.profile
    },
    assertCanParticipate: (p: { role: string }) => {
      if (isRestrictedRole(p.role)) throw error(403, 'Restricted')
    },
  }
})
vi.mock('#lib/server/players/directory.ts', () => ({
  loadPlayerDirectory: async () =>
    new Map([['me', { discord_id: '1', discord_username: 'cap', display_name: 'Cap' }]]),
}))
vi.mock('#lib/server/rate-limit.ts', () => ({ enforceRateLimit: async () => {} }))
vi.mock('#lib/server/scrims/sides.ts', () => ({
  sideForProfile: async () => h.side,
  leagueTeamsOf: async () => h.signed,
}))
vi.mock('#lib/server/subs/ask.ts', () => ({ askToSign: h.ask }))
vi.mock('#lib/server/subs/players.ts', () => ({
  loadSeasonRules: async () => ({ season: null, limits: { maxTotal: 99 } }),
  loadRoster: h.roster,
}))
vi.mock('#lib/server/subs/listings.ts', () => ({
  loadAvailability: async () => null,
  loadAvailableSubs: h.list,
  loadAsked: h.asked,
}))
vi.mock('#lib/server/teams/lookup.ts', () => ({
  loadTeamsById: async (ids: (string | null)[]) =>
    new Map(ids.filter(Boolean).map((id) => [id, { name: 'Alpha' }])),
}))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: { from: () => ({ upsert: h.upsert, delete: () => ({ eq: h.removed }) }) },
}))

import { actions, load } from './+page.server'

const USER = { sub: 'auth0|me' }
const TEAM = { column: 'team_id', id: 'team-a', profileId: 'me' }
const PICKUP = { column: 'profile_id', id: 'me', profileId: 'me' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const open = (user: unknown = USER): Promise<any> =>
  Promise.resolve(load({ locals: { user } } as never))
function submit(action: keyof typeof actions, fields: [string, string][] = []) {
  const body = new FormData()
  for (const [k, v] of fields) body.append(k, v)
  const request = new Request('https://site.test/subs', { method: 'POST', body })
  return actions[action]({ request, locals: { user: USER } } as never)
}

beforeEach(() => {
  h.profile = { id: 'me', role: 'user' }
  h.side = PICKUP
  h.signed = new Map()
  h.upsert.mockReset().mockResolvedValue({ error: null })
  h.removed.mockReset().mockResolvedValue({ error: null })
  h.list
    .mockReset()
    .mockResolvedValue([{ profileId: 'me' }, { profileId: 'p-1', discord: 'subby' }])
  h.roster.mockReset().mockResolvedValue([{ id: '1' }])
  h.asked.mockReset().mockResolvedValue(['p-1'])
  h.ask.mockReset().mockResolvedValue({ ok: true })
})

describe('who gets the list', () => {
  it('gives a captain everyone but themselves, and who they asked', async () => {
    h.side = TEAM
    const data = await open()
    expect(data.subs).toEqual([{ profileId: 'p-1', discord: 'subby' }])
    expect(data).toMatchObject({
      teamId: 'team-a',
      signedTo: { id: 'team-a', name: 'Alpha' },
      roster: [{ id: '1' }],
      limits: { maxTotal: 99 },
    })
    expect(data.asked).toEqual(['p-1'])
    expect(data.sender).toEqual({ captain: 'Cap', team: 'Alpha', discord: 'cap' })
    expect(h.asked).toHaveBeenCalledWith('team-a')
  })

  it('never loads it for a player without a team to run', async () => {
    const data = await open()
    expect(data).toMatchObject({
      viewer: 'player',
      subs: null,
      limits: null,
      roster: [],
      teamId: null,
      signedTo: null,
      sender: null,
    })
    expect(h.list).not.toHaveBeenCalled()
    expect(h.asked).not.toHaveBeenCalled()
  })

  it('gives it to an admin without a team', async () => {
    h.profile.role = 'admin'
    const data = await open()
    expect(data.subs).toHaveLength(1)
    expect(data).toMatchObject({ teamId: null, signedTo: null, roster: [] })
  })

  it('tells a player on a team which one, without the list', async () => {
    h.signed = new Map([['me', 'team-b']])
    expect(await open()).toMatchObject({ signedTo: { id: 'team-b', name: 'Alpha' }, subs: null })
  })

  it('gives nothing to signed-out and banned visitors', async () => {
    expect(await open(null)).toEqual({ viewer: 'signed-out' })
    h.profile.role = 'banned'
    expect(await open()).toEqual({ viewer: 'restricted' })
    expect(h.list).not.toHaveBeenCalled()
  })
})

describe('actions', () => {
  it('saves only the signed-in player’s own entry', async () => {
    const result = await submit('save', [
      ['days', '0'],
      ['roles', 'Flex'],
      ['duration', '14'],
      ['profile_id', 'someone-else'],
    ])
    expect(result).toEqual({ saved: true })
    expect(h.upsert.mock.calls[0][0]).toMatchObject({
      profile_id: 'me',
      days: [0],
      roles: ['Flex'],
    })
  })

  it('refuses an entry without days and one from a banned player', async () => {
    expect(await submit('save', [['duration', '14']])).toMatchObject({ status: 400 })
    h.profile.role = 'banned'
    await expect(submit('save')).rejects.toMatchObject({ status: 403 })
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('refuses an entry from a player who is on a team', async () => {
    h.signed = new Map([['me', 'team-b']])
    const valid: [string, string][] = [
      ['days', '0'],
      ['roles', 'Flex'],
      ['duration', '14'],
    ]
    expect(await submit('save', valid)).toMatchObject({ status: 409 })
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('removes the player’s own entry', async () => {
    expect(await submit('remove')).toEqual({ removed: true })
    expect(h.removed).toHaveBeenCalledWith('profile_id', 'me')
  })

  it('asks for the captain’s side and passes a refusal on', async () => {
    h.side = TEAM
    const fields: [string, string][] = [['profile_id', 'p-1']]
    expect(await submit('ask', fields)).toEqual({ asked: 'p-1' })
    expect(h.ask.mock.calls[0].slice(0, 2)).toEqual([TEAM, { profileId: 'p-1' }])
    h.ask.mockResolvedValue({ ok: false, status: 409, error: 'No.' })
    expect(await submit('ask', fields)).toMatchObject({
      status: 409,
      data: { error: 'No.', askedId: 'p-1' },
    })
    h.side = null
    await expect(submit('ask', fields)).rejects.toMatchObject({ status: 403 })
  })
})
