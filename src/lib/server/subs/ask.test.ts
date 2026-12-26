import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Availability } from '#lib/subs.ts'

const h = vi.hoisted(() => ({
  availability: null as null | Availability,
  players: new Map<string, Record<string, unknown>>(),
  playerTeam: null as string | null,
  teamMatches: [] as unknown[],
  released: true,
  rating: 20,
  roster: [] as unknown[],
  dryRun: false,
  config: { token: 't', guildId: 'g' } as { token: string; guildId: string } | null,
  dm: vi.fn(),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { name: 'Al*pha' }, error: null }) }),
      }),
    }),
  },
}))
vi.mock('#lib/server/subs/players.ts', () => ({
  loadSeasonRules: async () => ({
    season: null,
    limits: h.released ? { minTotal: 94, maxTotal: 99, maxHighTotal: 63, maxImmortals: 3 } : null,
  }),
  loadRoster: async () => h.roster,
  loadPlayerFacts: async () => new Map([['p-1', { name: 'Subby', rating: h.rating }]]),
}))
vi.mock('#lib/server/subs/listings.ts', () => ({
  loadTeamMatches: async () => new Map([[h.playerTeam, h.teamMatches]]),
  loadAvailability: async () => h.availability,
  loadUpcomingMatches: async (teamId: string) =>
    teamId === 'team-a'
      ? [
          {
            id: 'm-1',
            // Sunday evening, Central.
            scheduledAt: '2026-12-21T02:00:00Z',
            bestOf: 3,
            opponentId: 'team-b',
            opponent: 'Bravo',
          },
        ]
      : [],
}))
vi.mock('#lib/server/players/directory.ts', () => ({ loadPlayerDirectory: async () => h.players }))
vi.mock('#lib/server/scrims/sides.ts', () => ({
  leagueTeamsOf: async () => new Map(h.playerTeam ? [['p-1', h.playerTeam]] : []),
}))
vi.mock('#lib/server/discord/config.ts', () => ({
  isDryRun: () => h.dryRun,
  siteUrl: () => 'https://site.test',
}))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  DiscordApiError: class extends Error {
    constructor(_status: number, message: string) {
      super(message)
    }
  },
  discordConfig: () => h.config,
  sendDirectMessage: h.dm,
}))

import { DiscordApiError } from '#lib/server/discord-events/api.ts'
import { setPostStore, type PostKey, type PostRow } from '#lib/server/discord/posts.ts'
import { askToSub } from './ask'

const NOW = new Date('2026-12-16T18:00:00Z')
const side = { column: 'team_id' as const, id: 'team-a', profileId: 'cap' }
const target = { profileId: 'p-1', matchId: 'm-1', outId: '5', playingIds: [] as string[] }

beforeEach(() => {
  h.availability = {
    days: [0],
    roles: ['Flex'],
    earliestStart: null,
    latestStart: null,
    availableUntil: '2026-12-30T00:00:00Z',
  }
  h.players = new Map([
    ['p-1', { role: 'user', discord_id: '111', discord_username: 'subby' }],
    ['cap', { role: 'user', display_name: 'Cap_1', discord_id: '222' }],
  ])
  h.playerTeam = null
  h.teamMatches = []
  h.released = true
  h.rating = 20
  // The four who stay total 76, so a sub fits from 18 to 23.
  h.roster = [1, 2, 3, 4, 5].map((n) => ({ id: String(n), name: `P${n}`, rating: 19 }))
  h.dryRun = false
  h.config = { token: 't', guildId: 'g' }
  h.dm.mockReset().mockResolvedValue({ id: 'msg-1' })
  const rows = new Map<string, PostRow>()
  const id = (k: PostKey) => `${k.kind}|${k.subjectId}|${k.channel}`
  setPostStore({
    get: async (k) => rows.get(id(k)) ?? null,
    claim: async (k, threadId) => {
      if (rows.has(id(k))) return false
      rows.set(id(k), { messageId: null, threadId, updatedAt: NOW.toISOString() })
      return true
    },
    save: async (k, messageId, threadId) => {
      rows.set(id(k), { messageId, threadId, updatedAt: NOW.toISOString() })
    },
    remove: async (k) => {
      rows.delete(id(k))
    },
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('askToSub', () => {
  it('DMs the player once per match, with names escaped and no pings', async () => {
    expect(await askToSub(side, target, NOW)).toEqual({ ok: true })
    const [, userId, body] = h.dm.mock.calls[0]
    expect(userId).toBe('111')
    expect(body.content).toContain('**Cap\\_1** is looking for a sub for **Al\\*pha**')
    expect(body.content).toContain('<@222>')
    expect(body.content).toContain('https://site.test/matches/m-1')
    expect(body.content).toContain('<https://site.test/subs?tab=available>')
    expect(body.allowed_mentions).toEqual({ parse: [] })

    expect(await askToSub(side, target, NOW)).toMatchObject({ ok: false, status: 409 })
    expect(h.dm).toHaveBeenCalledTimes(1)
  })

  it.each<[string, () => void, number]>([
    ['a player who is not available', () => (h.availability = null), 409],
    ['a day the player did not pick', () => (h.availability!.days = [1]), 409],
    ['a start too early for the player', () => (h.availability!.earliestStart = 21), 409],
    ['a banned player', () => (h.players.get('p-1')!.role = 'banned'), 409],
    ['a player on the opposing team', () => (h.playerTeam = 'team-b'), 409],
    ['a player already on the team', () => (h.playerTeam = 'team-a'), 409],
    ['a lineup still missing four of six', () => h.roster.push({ id: '6', rating: 19 }), 400],
    ['a player without Discord', () => (h.players.get('p-1')!.discord_id = null), 409],
    ['a captain without Discord', () => (h.players.get('cap')!.discord_id = null), 409],
    ['a site without the bot', () => (h.config = null), 503],
  ])('refuses %s', async (_, arrange, status) => {
    arrange()
    expect(await askToSub(side, target, NOW)).toMatchObject({ ok: false, status })
    expect(h.dm).not.toHaveBeenCalled()
  })

  it('refuses a sub who breaks a limit, with the reason, until ratings are private', async () => {
    h.rating = 24.4
    expect(await askToSub(side, target, NOW)).toEqual({
      ok: false,
      status: 409,
      error: 'Over the cap. Total rating 100.40 is over 99 by 1.40.',
    })
    expect(h.dm).not.toHaveBeenCalled()
    h.released = false
    expect(await askToSub(side, { ...target, outId: '' }, NOW)).toEqual({ ok: true })
  })

  it('needs to know who’s out, and refuses a sub whose own team is playing', async () => {
    expect(await askToSub(side, { ...target, outId: '' }, NOW)).toMatchObject({ status: 400 })
    h.playerTeam = 'team-c'
    h.teamMatches = [{ scheduledAt: '2026-12-21T01:00:00Z', bestOf: 3, opponent: 'Delta' }]
    expect(await askToSub(side, target, NOW)).toMatchObject({
      status: 409,
      error: 'Their team plays Delta at 7:00 PM CT.',
    })
    expect(h.dm).not.toHaveBeenCalled()
  })

  it('refuses players without a team, other teams’ matches and yourself', async () => {
    const pickup = { column: 'profile_id' as const, id: 'cap', profileId: 'cap' }
    expect(await askToSub(pickup, target, NOW)).toMatchObject({ status: 403 })
    expect(await askToSub({ ...side, id: 'team-z' }, target, NOW)).toMatchObject({ status: 404 })
    expect(await askToSub(side, { ...target, profileId: 'cap' }, NOW)).toMatchObject({
      status: 400,
    })
    expect(h.dm).not.toHaveBeenCalled()
  })

  it('says when DMs are closed, and lets the captain try again later', async () => {
    h.dm.mockRejectedValueOnce(new DiscordApiError(403, 'failed (403): {"code": 50007}'))
    const result = await askToSub(side, target, NOW)
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(!result.ok && result.error).toContain('subby')
    expect(await askToSub(side, target, NOW)).toEqual({ ok: true })
  })

  it('reports a Discord failure', async () => {
    h.dm.mockRejectedValueOnce(new Error('boom'))
    expect(await askToSub(side, target, NOW)).toMatchObject({ ok: false, status: 502 })
  })

  it('only logs in a dry run', async () => {
    h.dryRun = true
    expect(await askToSub(side, target, NOW)).toEqual({ ok: true })
    expect(h.dm).not.toHaveBeenCalled()
  })
})
