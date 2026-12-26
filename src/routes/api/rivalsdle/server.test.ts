import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  viewer: null as string | null,
  games: [] as { day: string; guesses: string[]; solved: boolean }[],
  rpc: vi.fn(),
}))
const player = (id: string) => ({
  id,
  name: id,
  team: null,
  teamIds: [],
  agents: ['Sova'],
  rank: 'Diamond 1',
  season: 5,
  acs: 200,
  finish: 3,
})
vi.mock('#lib/server/auth/viewer.ts', () => ({ getViewerProfileId: async () => h.viewer }))
vi.mock('#lib/server/rivalsdle/puzzle.ts', async (original) => ({
  centralDay: (await original<typeof import('#lib/server/rivalsdle/puzzle.ts')>()).centralDay,
  loadPuzzle: async (day: string) => {
    const players = ['a', 'b', 'c'].map(player)
    return { day, number: 1, answer: players[0], players }
  },
}))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    rpc: h.rpc,
    from: () => ({
      select: () => ({
        eq: () => ({ order: () => ({ range: async () => ({ data: h.games, error: null }) }) }),
      }),
    }),
  },
}))

import { POST } from './+server'

const DAY = '2027-01-02'
const play = async (body: unknown) => {
  const request = new Request('https://site.test/api/rivalsdle', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return (await POST({ request, locals: { user: null } } as never)).json()
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-02T18:00:00Z'), toFake: ['Date'] })
  h.viewer = null
  h.games = []
  // Stands in for the database function: append unless repeated or over.
  h.rpc.mockReset().mockImplementation(async (_name, args) => {
    const game = h.games[0] ?? { day: args.p_day, guesses: [], solved: false }
    if (!game.solved && !game.guesses.includes(args.p_guess)) {
      game.guesses.push(args.p_guess)
      game.solved = args.p_solved
    }
    h.games = [game]
    return { error: null }
  })
})

it("marks a guest's guesses without saving anything or naming the answer", async () => {
  const { game, stats } = await play({ day: DAY, guesses: ['b'] })
  expect(game).toMatchObject({ status: 'playing', answer: null, rows: [{ player: { id: 'b' } }] })
  expect(stats).toBeNull()
  expect(h.rpc).not.toHaveBeenCalled()
})

it('saves a signed-in player, and a resent request changes nothing', async () => {
  h.viewer = 'me'
  await play({ day: DAY, guesses: ['b'] })
  const twice = await play({ day: DAY, guesses: ['b'] })
  expect(twice.game.rows).toHaveLength(1)
  const solved = await play({ day: DAY, guesses: ['b', 'a'] })
  expect(solved.game).toMatchObject({ status: 'solved', answer: { player: { id: 'a' } } })
  expect(solved.stats).toMatchObject({ played: 1, solved: 1, streak: 1, monthPoints: 8 })
})

it('goes by the saved game, not by what the browser says it holds', async () => {
  h.viewer = 'me'
  h.games = [{ day: DAY, guesses: ['c', 'b'], solved: false }]
  const { game } = await play({ day: DAY, guesses: ['a'] })
  expect(game.rows.map((r: { player: { id: string } }) => r.player.id)).toEqual(['c', 'b', 'a'])
})

it.each([
  ['yesterday’s game', { day: '2027-01-01', guesses: ['b'] }, 409],
  ['a stranger', { day: DAY, guesses: ['nobody'] }, 400],
  ['too many guesses', { day: DAY, guesses: Array(7).fill('b') }, 400],
  ['an empty guess list', { day: DAY, guesses: [] }, 400],
  ['no guesses at all', { day: DAY }, 400],
  ['something that is not an object', null, 400],
])('refuses %s', async (_what, body, status) => {
  await expect(play(body)).rejects.toMatchObject({ status })
})
