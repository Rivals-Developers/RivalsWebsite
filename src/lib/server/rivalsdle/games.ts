import {
  MAX_GUESSES,
  bestStreak,
  compare,
  currentStreak,
  pointsFor,
  type CluePlayer,
  type GameState,
  type GuessRow,
  type PlayerStats,
} from '#lib/rivalsdle.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { centralDay, type Puzzle } from '#lib/server/rivalsdle/puzzle.ts'
import { fetchAllRows } from '#lib/server/supabase/fetch-all.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type Game = { day: string; guesses: string[]; solved: boolean }

function toRow(player: CluePlayer, answer: CluePlayer): GuessRow {
  const { teamIds: _teamIds, agents, ...shown } = player
  return { player: { ...shown, agent: agents[0] ?? null }, marks: compare(player, answer) }
}

/** The board for these guesses. The answer is only in it once the game is over. */
export function gameState(puzzle: Puzzle, guesses: string[], nextAt: string): GameState {
  const { answer, players } = puzzle
  const rows = guesses.flatMap((id) => {
    const player = players.find((p) => p.id === id)
    return player ? [toRow(player, answer)] : []
  })
  const status = guesses.includes(answer.id)
    ? 'solved'
    : guesses.length >= MAX_GUESSES
      ? 'missed'
      : 'playing'
  return {
    day: puzzle.day,
    number: puzzle.number,
    nextAt,
    rows,
    status,
    answer: status === 'playing' ? null : toRow(answer, answer),
  }
}

/** The guesses that count: known players, once each, up to the answer or the last try. */
export function validGuesses(puzzle: Puzzle, guesses: string[]): string[] {
  const known = new Set(puzzle.players.map((p) => p.id))
  const list = [...new Set(guesses)].filter((id) => known.has(id))
  const solvedAt = list.indexOf(puzzle.answer.id)
  return list.slice(0, solvedAt < 0 ? MAX_GUESSES : Math.min(solvedAt + 1, MAX_GUESSES))
}

/** Everything this player has played, newest first. */
export async function loadGames(profileId: string): Promise<Game[]> {
  return fetchAllRows<Game>(() =>
    supabaseAdmin
      .from('rivalsdle_games')
      .select('day, guesses, solved')
      .eq('profile_id', profileId)
      .order('day', { ascending: false })
  )
}

/** Save the guesses this player hasn't made yet, in order, and return their games. */
export async function saveGuesses(
  puzzle: Puzzle,
  profileId: string,
  guesses: string[]
): Promise<Game[]> {
  for (const guess of validGuesses(puzzle, guesses)) {
    // The database skips a repeat, and anything after the game is over.
    const { error } = await supabaseAdmin.rpc('rivalsdle_guess', {
      p_day: puzzle.day,
      p_profile_id: profileId,
      p_guess: guess,
      p_solved: guess === puzzle.answer.id,
    })
    if (error) throw new Error(`Failed to save a Rivalsdle guess: ${error.message}`)
  }
  const games = await loadGames(profileId)
  if (games.some((g) => g.day === puzzle.day && isOver(g))) cache.delete(puzzle.day)
  return games
}

const points = (game: Game) => pointsFor({ solved: game.solved, tries: game.guesses.length })
const isOver = (game: Game) => game.solved || game.guesses.length >= MAX_GUESSES

export function playerStats(games: Game[], today: string): PlayerStats {
  const over = games.filter(isOver)
  const solved = over.filter((g) => g.solved)
  const days = solved.map((g) => g.day)
  return {
    played: over.length,
    solved: solved.length,
    streak: currentStreak(days, today),
    bestStreak: bestStreak(days),
    byGuesses: Array.from(
      { length: MAX_GUESSES },
      (_, i) => solved.filter((g) => g.guesses.length === i + 1).length
    ),
    monthPoints: over
      .filter((g) => g.day.slice(0, 7) === today.slice(0, 7))
      .reduce((sum, g) => sum + points(g), 0),
  }
}

export type MonthRow = { profileId: string; points: number; solved: number; guesses: number }

/** Most points first; ties go to more days solved, then fewer guesses. Full ties share a rank. */
export function rankMonth(
  games: (Game & { profile_id: string })[]
): (MonthRow & { rank: number })[] {
  const rows = [...Map.groupBy(games.filter(isOver), (g) => g.profile_id)].map(
    ([profileId, played]): MonthRow => ({
      profileId,
      points: played.reduce((sum, g) => sum + points(g), 0),
      solved: played.filter((g) => g.solved).length,
      guesses: played.reduce((sum, g) => sum + g.guesses.length, 0),
    })
  )
  const order = (a: MonthRow, b: MonthRow) =>
    b.points - a.points || b.solved - a.solved || a.guesses - b.guesses
  rows.sort(order)
  return rows.map((row) => ({ ...row, rank: rows.findIndex((r) => order(r, row) === 0) + 1 }))
}

async function readLeaderboard(today: string) {
  const [games, streaks] = await Promise.all([
    fetchAllRows<Game & { profile_id: string }>(() =>
      supabaseAdmin
        .from('rivalsdle_games')
        .select('day, profile_id, guesses, solved')
        .gte('day', `${today.slice(0, 7)}-01`)
        .lte('day', today)
        .order('day')
        .order('profile_id')
    ),
    fetchAllRows<{ profile_id: string; streak: number }>(() =>
      supabaseAdmin
        .rpc('rivalsdle_streaks', { p_today: today })
        .order('streak', { ascending: false })
        .order('profile_id')
    ),
  ])
  const month = rankMonth(games)
  const directory = await loadPlayerDirectory([
    ...month.map((r) => r.profileId),
    ...streaks.map((r) => r.profile_id),
  ])
  const nameOf = (id: string) => {
    const player = directory.get(id)
    return player?.display_name?.trim() || player?.riot_name?.trim() || 'Unnamed player'
  }
  return {
    month: month.map((row) => ({ ...row, name: nameOf(row.profileId) })),
    streaks: streaks.map((row) => ({
      profileId: row.profile_id,
      name: nameOf(row.profile_id),
      streak: row.streak,
      rank: streaks.findIndex((r) => r.streak === row.streak) + 1,
    })),
  }
}

const cache = new TtlCache<Awaited<ReturnType<typeof readLeaderboard>>>({
  ttlMs: 60_000,
  maxEntries: 2,
})

/** This month's points and the running streaks, up to a minute old. */
export function loadLeaderboard(now: Date) {
  const { day } = centralDay(now)
  return cache.wrap(day, () => readLeaderboard(day))
}
