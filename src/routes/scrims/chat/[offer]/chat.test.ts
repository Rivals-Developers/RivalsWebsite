import { beforeEach, expect, it, vi } from 'vitest'
import { __resetRateLimits } from '#lib/server/rate-limit.ts'
import { GET, POST } from './+server'

const m = vi.hoisted(() => ({
  dev: true,
  role: 'captain',
  team: 'a',
  status: 'pending',
  list: vi.fn(),
  send: vi.fn(),
}))
vi.mock('$app/env', () => ({
  get dev() {
    return m.dev
  },
}))
vi.mock('#lib/env-public.ts', () => ({ env: { PUBLIC_SCRIMS_ENABLED: 'true' } }))
vi.mock('#lib/server/auth/profile.ts', () => ({
  requireProfile: async () => ({ id: 'person', display_name: 'Sam' }),
}))
vi.mock('#lib/server/scrims/sides.ts', async (original) => ({
  ...(await original<object>()),
  sideForProfile: async () => ({ column: 'team_id', id: m.team, profileId: 'person' }),
}))
vi.mock('#lib/server/teams/membership.ts', () => ({
  getActiveMemberships: async () => [{ team_id: m.team, role: m.role }],
  isCaptainLike: (role: string | null | undefined) => role === 'captain' || role === 'manager',
}))
vi.mock('#lib/server/scrims/test-preview.ts', () => ({ previewConfig: () => null }))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  discordConfig: () => ({ guildId: 'guild' }),
  listMessages: m.list,
  sendMessage: m.send,
}))
vi.mock('#lib/supabase/admin.ts', () => {
  const q = {
    select: () => q,
    eq: () => q,
    maybeSingle: async () => ({
      data: {
        id: '00000000-0000-4000-8000-000000000900',
        team_id: 'a',
        status: m.status,
        proposed_at: '2099-01-01',
        discord_thread_id: 'thread',
        request: {
          team_id: 'b',
          status: m.status === 'accepted' ? 'booked' : 'open',
          accepted_offer_id: '00000000-0000-4000-8000-000000000900',
        },
      },
    }),
  }
  return { supabaseAdmin: { from: () => q, rpc: async () => ({ data: 0, error: null }) } }
})
const event = () =>
  ({
    locals: {},
    params: { offer: '00000000-0000-4000-8000-000000000900' },
    url: new URL('http://localhost/scrims/chat/offer'),
    request: new Request('http://localhost/scrims/chat/offer', {
      method: 'POST',
      headers: { origin: 'http://localhost' },
      body: 'Hello @everyone',
    }),
  }) as Parameters<typeof GET>[0]
beforeEach(() => {
  vi.clearAllMocks()
  __resetRateLimits()
  m.dev = true
  m.team = 'a'
  m.role = 'captain'
  m.status = 'pending'
})
it.each([
  ['other', 'captain', 'pending', 404],
  ['a', 'player', 'pending', 403],
  ['b', 'captain', 'declined', 410],
])('rejects %s %s %s before contacting Discord', async (team, role, status, code) => {
  Object.assign(m, { team, role, status })
  await expect(GET(event())).rejects.toMatchObject({ status: code })
  await expect(POST(event())).rejects.toMatchObject({ status: code })
  expect(m.list).not.toHaveBeenCalled()
  expect(m.send).not.toHaveBeenCalled()
})
it('routes both captains to the same private thread before and after acceptance', async () => {
  m.send.mockResolvedValue({ id: '123', timestamp: '2026-12-16T18:00:00Z' })
  const sent = await POST(event())
  expect((await sent.json()).message).toMatchObject({
    id: '123',
    author: 'Sam',
    source: 'Website',
    text: 'Hello @everyone',
  })
  expect(m.send).toHaveBeenCalledWith(
    expect.anything(),
    'thread',
    expect.objectContaining({ allowed_mentions: { parse: [] } })
  )
  m.team = 'b'
  m.status = 'accepted'
  m.list.mockResolvedValue([
    { author: { bot: true }, content: 'Booked' },
    { author: { bot: true }, content: m.send.mock.calls[0][2].content },
    { author: { username: 'Alex' }, content: 'Hi' },
  ])
  const response = await GET(event())
  expect(m.list).toHaveBeenCalledWith(expect.anything(), 'thread', 100)
  expect((await response.json()).messages).toEqual([
    expect.objectContaining({ author: 'Sam', text: 'Hello @everyone' }),
    expect.objectContaining({ author: 'Alex', text: 'Hi' }),
  ])
})

it('uses short polling requests in production and refuses to run a gateway in a function', async () => {
  m.dev = false
  m.list.mockResolvedValue([])
  const response = await GET(event())
  expect((await response.json()).pollMs).toBe(2000)
  const next = event()
  next.request.headers.set('if-none-match', response.headers.get('etag')!)
  expect((await GET(next)).status).toBe(304)
  m.role = 'manager'
  expect((await GET(next)).status).toBe(304)
  m.role = 'player'
  await expect(GET(next)).rejects.toMatchObject({ status: 403 })
  m.role = 'captain'
  const live = event()
  live.url.searchParams.set('live', '')
  await expect(GET(live)).rejects.toMatchObject({ status: 404 })
})
