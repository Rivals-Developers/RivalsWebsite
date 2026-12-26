import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { gameState, loadGames, playerStats } from '#lib/server/rivalsdle/games.ts'
import { centralDay, loadPuzzle } from '#lib/server/rivalsdle/puzzle.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  const { day, nextAt } = centralDay(new Date())
  const [puzzle, profileId] = await Promise.all([loadPuzzle(day), getViewerProfileId(locals.user)])
  if (!puzzle) return { game: null, players: [], stats: null }

  const games = profileId ? await loadGames(profileId) : null
  const guesses = games?.find((g) => g.day === day)?.guesses ?? []
  return {
    game: gameState(puzzle, guesses, nextAt),
    // Names only: the clue values would let anyone work out the answer from one guess.
    players: puzzle.players
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    /** Null for guests, whose games stay in their browser. */
    stats: games && playerStats(games, day),
  }
}
