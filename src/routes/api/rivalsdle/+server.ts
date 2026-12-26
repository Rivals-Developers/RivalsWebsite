import { error, json, type RequestHandler } from '@sveltejs/kit'
import { MAX_GUESSES } from '#lib/rivalsdle.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { gameState, playerStats, saveGuesses, validGuesses } from '#lib/server/rivalsdle/games.ts'
import { centralDay, loadPuzzle } from '#lib/server/rivalsdle/puzzle.ts'

/**
 * Play today's Rivalsdle. The body is `{ day, guesses }` with every guess so far, in order.
 * A signed-in player's are saved; a guest's live in their browser and are only marked here.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
  const body = await request.json().catch(() => null)
  const guesses: unknown = body?.guesses
  if (
    !Array.isArray(guesses) ||
    guesses.length < 1 ||
    guesses.length > MAX_GUESSES ||
    !guesses.every((id): id is string => typeof id === 'string')
  )
    throw error(400, 'Pick a player from the list.')

  const { day, nextAt } = centralDay(new Date())
  if (body.day !== day) throw error(409, 'That game has ended. A new player is up.')
  const puzzle = await loadPuzzle(day)
  if (!puzzle) throw error(404, 'There is no player to guess today.')
  if (guesses.some((id) => !puzzle.players.some((p) => p.id === id)))
    throw error(400, 'Pick a player from the list.')

  const profileId = await getViewerProfileId(locals.user)
  if (!profileId)
    return json({ game: gameState(puzzle, validGuesses(puzzle, guesses), nextAt), stats: null })

  const games = await saveGuesses(puzzle, profileId, guesses)
  const saved = games.find((g) => g.day === day)?.guesses ?? []
  return json({ game: gameState(puzzle, saved, nextAt), stats: playerStats(games, day) })
}
