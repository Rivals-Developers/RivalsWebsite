import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CluePlayer } from '#lib/rivalsdle.ts'

type SavedGame = { day: string; profile_id: string; guesses: string[]; solved: boolean }
const h = vi.hoisted(() => ({
  games: [] as SavedGame[],
  leaderboardReads: 0,
  lteDays: [] as string[],
}))

vi.mock('#lib/server/players/directory.ts', () => ({
  loadPlayerDirectory: async (ids: string[]) =>
    new Map(
      ids.map((id) => [id, { profile_id: id, display_name: `Player ${id}`, riot_name: null }])
    ),
}))

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => {
        let profileId: string | null = null
        let gteDay: string | null = null
        let lteDay: string | null = null
        const chain = {
          eq: (_: string, value: string) => {
            profileId = value
            return chain
          },
          gte: (_: string, value: string) => {
            gteDay = value
            return chain
          },
          lte: (_: string, value: string) => {
            lteDay = value
            h.lteDays.push(value)
            return chain
          },
          order: () => chain,
          range: async () => {
            if (!profileId) h.leaderboardReads++
            const data = h.games.filter(
              (g) =>
                (!profileId || g.profile_id === profileId) &&
                (!gteDay || g.day >= gteDay) &&
                (!lteDay || g.day <= lteDay)
            )
            return { data, error: null }
          },
        }
        return chain
      },
    }),
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === 'rivalsdle_guess') {
        const day = args.p_day as string
        const profile_id = args.p_profile_id as string
        const guess = args.p_guess as string
        const solved = args.p_solved as boolean
        const existing = h.games.find((g) => g.day === day && g.profile_id === profile_id)
        if (!existing) h.games.push({ day, profile_id, guesses: [guess], solved })
        else if (
          !existing.solved &&
          existing.guesses.length < 6 &&
          !existing.guesses.includes(guess)
        ) {
          existing.guesses.push(guess)
          existing.solved = solved
        }
        return Promise.resolve({ error: null })
      }
      const chain = {
        order: () => chain,
        range: async () => ({ data: [], error: null }),
      }
      return chain
    },
  },
}))

import {
  gameState,
  loadLeaderboard,
  playerStats,
  rankMonth,
  saveGuesses,
  validGuesses,
} from './games'

beforeEach(() => {
  h.games = []
  h.leaderboardReads = 0
  h.lteDays = []
})

const player = (id: string): CluePlayer => ({
  id,
  name: `Name ${id}`,
  team: null,
  teamIds: ['secret-team'],
  agents: ['Sova', 'Fade'],
  rank: 'Diamond 1',
  season: 5,
  acs: 200,
  finish: 3,
})
const players = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(player)
const puzzle = { day: '2027-01-02', number: 3, answer: players[0], players }
const state = (guesses: string[]) => gameState(puzzle, guesses, '2027-01-03T06:00:00.000Z')
const game = (day: string, tries: number, solved = true) => ({
  day,
  solved,
  guesses: Array.from({ length: tries }, (_, i) => String(i)),
})

describe('gameState', () => {
  it('keeps the answer out of a game that is still going', () => {
    const playing = state(['b', 'c'])
    expect(playing).toMatchObject({ status: 'playing', answer: null, number: 3 })
    expect(JSON.stringify(playing)).not.toContain('Name a')
    // Past teams and spare agents would give away more than the board shows.
    expect(JSON.stringify(playing)).not.toMatch(/secret-team|Fade/)
  })
  it('shows it once solved or out of guesses', () => {
    expect(state(['b', 'a'])).toMatchObject({ status: 'solved', answer: { player: { id: 'a' } } })
    expect(state(['b', 'c', 'd', 'e', 'f', 'g'])).toMatchObject({
      status: 'missed',
      answer: { player: { id: 'a' } },
    })
  })
})

it('drops repeats, strangers, and anything after the answer', () => {
  expect(validGuesses(puzzle, ['b', 'b', 'stranger', 'a', 'c'])).toEqual(['b', 'a'])
  expect(validGuesses(puzzle, ['b', 'c', 'd', 'e', 'f', 'g', 'a'])).toHaveLength(6)
})

it('sums up a player: unfinished games count for nothing, points are this month only', () => {
  const games = [
    game('2027-01-02', 3, false),
    game('2027-01-01', 1),
    game('2026-12-31', 4),
    game('2026-12-30', 6, false),
  ]
  expect(playerStats(games, '2027-01-02')).toEqual({
    played: 3,
    solved: 2,
    streak: 2,
    bestStreak: 2,
    byGuesses: [1, 0, 0, 1, 0, 0],
    monthPoints: 10,
  })
})

it('ranks the month by points, then days solved, then fewer guesses, and shares full ties', () => {
  const by = (profile_id: string, ...games: ReturnType<typeof game>[]) =>
    games.map((g) => ({ ...g, profile_id }))
  const [d1, d2] = ['2027-01-01', '2027-01-02']
  const rows = rankMonth([
    ...by('one-solve', game(d1, 2), game(d2, 6, false)), // 9
    ...by('two-solves', game(d1, 3), game(d2, 6)), // 9
    ...by('tied-a', game(d1, 4), game(d2, 4)), // 10
    ...by('tied-b', game(d1, 3), game(d2, 5)), // 10, in as many guesses
    ...by('unfinished', game(d1, 2, false)),
  ])
  expect(rows.map((r) => [r.rank, r.profileId, r.points])).toEqual([
    [1, 'tied-a', 10],
    [1, 'tied-b', 10],
    [3, 'two-solves', 9],
    [4, 'one-solve', 9],
  ])
})

it('refreshes the cached leaderboard once a game finishes and ignores future-dated rows', async () => {
  const now = new Date('2027-01-02T18:00:00Z') // 2027-01-02 Central
  h.games.push({ day: '2027-01-03', profile_id: 'future', guesses: ['a'], solved: true })

  const before = await loadLeaderboard(now)
  expect(before.month).toEqual([])
  expect(h.lteDays).toContain('2027-01-02')
  expect(h.leaderboardReads).toBe(1)

  // Mid-game guesses do not bust the cache.
  await saveGuesses(puzzle, 'u1', ['b'])
  await loadLeaderboard(now)
  expect(h.leaderboardReads).toBe(1)

  // Finishing the game clears today's cached board so the next read includes it.
  await saveGuesses(puzzle, 'u1', ['b', 'a'])
  const after = await loadLeaderboard(now)
  expect(h.leaderboardReads).toBe(2)
  expect(after.month).toEqual([
    { profileId: 'u1', name: 'Player u1', points: 8, solved: 1, guesses: 2, rank: 1 },
  ])
})
