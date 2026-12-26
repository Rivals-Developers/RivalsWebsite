import { randomInt } from 'node:crypto'
import { centralClock, centralToUtc } from '#lib/central-time.ts'
import { unknownClues, type CluePlayer } from '#lib/rivalsdle.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { loadCluePlayers } from '#lib/server/rivalsdle/clues.ts'
import { fetchAllRows } from '#lib/server/supabase/fetch-all.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

export type Puzzle = { day: string; number: number; answer: CluePlayer; players: CluePlayer[] }

/** An answer may have at most this many clues the site doesn't know. */
const MAX_UNKNOWN_CLUES = 1
/** After everyone has had a turn, the most recent answers still wait this many days. */
const REPEAT_GAP = 30

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

/** Today's Central date, and the instant it ends. */
export function centralDay(now: Date): { day: string; nextAt: string } {
  const { year, month, day } = centralClock(now)
  return {
    day: isoDay(new Date(Date.UTC(year, month - 1, day))),
    nextAt: centralToUtc(year, month, day + 1, 0, 0).toISOString(),
  }
}

/** Pick from the players who have been the answer the fewest times. `past` is newest first. */
export function pickAnswer(
  players: CluePlayer[],
  past: string[],
  random: (max: number) => number = randomInt
): CluePlayer | null {
  const eligible = players.filter((p) => unknownClues(p) <= MAX_UNKNOWN_CLUES)
  if (!eligible.length) return null
  const uses = (p: CluePlayer) => past.filter((id) => id === p.id).length
  const fewest = Math.min(...eligible.map(uses))
  const due = eligible.filter((p) => uses(p) === fewest)
  const recent = new Set(past.slice(0, REPEAT_GAP))
  const rested = due.filter((p) => !recent.has(p.id))
  const from = rested.length ? rested : due
  return from[random(from.length)]
}

async function readPuzzle(day: string): Promise<Puzzle | null> {
  const { data, error } = await supabaseAdmin
    .from('rivalsdle_puzzles')
    .select('number, answer_id, players')
    .eq('day', day)
    .maybeSingle()
  if (error) throw new Error(`Failed to load today's Rivalsdle: ${error.message}`)
  if (!data) return null
  const players = data.players as CluePlayer[]
  const answer = players.find((p) => p.id === data.answer_id)
  if (!answer) throw new Error(`The Rivalsdle for ${day} is missing its answer`)
  return { day, number: data.number as number, answer, players }
}

async function loadPastPuzzles() {
  return fetchAllRows<{ number: number; answer_id: string }>(() =>
    supabaseAdmin
      .from('rivalsdle_puzzles')
      .select('number, answer_id')
      .order('number', { ascending: false })
  )
}

async function createPuzzle(day: string): Promise<Puzzle | null> {
  const [players, firstPast] = await Promise.all([loadCluePlayers(), loadPastPuzzles()])
  let past = firstPast
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) past = await loadPastPuzzles()
    const answer = pickAnswer(
      players,
      past.map((p) => p.answer_id)
    )
    if (!answer) return null
    const { error } = await supabaseAdmin
      .from('rivalsdle_puzzles')
      .insert({ day, number: (past[0]?.number ?? 0) + 1, answer_id: answer.id, players })
    if (!error) return readPuzzle(day)
    if (error.code !== '23505')
      throw new Error(`Failed to start today's Rivalsdle: ${error.message}`)
    // 23505: either another request made today's first, or another day took this number at midnight.
    const existing = await readPuzzle(day)
    if (existing) return existing
  }
  throw new Error(`Failed to start today's Rivalsdle: puzzle number conflicted repeatedly`)
}

// A day's puzzle never changes once made.
const cache = new TtlCache<Puzzle | null>({ ttlMs: 60 * 60_000, maxEntries: 2 })

/** Today's puzzle, made by the first visitor of the day. Null when nobody can be the answer. */
export function loadPuzzle(day: string): Promise<Puzzle | null> {
  return cache.wrap(
    day,
    async () => (await readPuzzle(day)) ?? (await createPuzzle(day)),
    (puzzle) => puzzle !== null
  )
}
