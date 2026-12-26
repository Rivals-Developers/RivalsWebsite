import { normalizeAgentKey } from '#lib/icons.ts'
import { parseRank } from '#lib/ranks/ranks.ts'

/* The rules of Rivalsdle, the daily guess-the-player game. No database, no answer. */

export const MAX_GUESSES = 6

/** Column order everywhere: the board, the marks, the shared grid. */
export const CLUES = [
  'Team',
  'Top agent',
  'Peak rank',
  'First season',
  'Career ACS',
  'Best finish',
] as const

/** 1 champion, 2 runner-up, 3 third, 4 fourth to eighth, 5 ninth or lower. */
export type FinishGroup = 1 | 2 | 3 | 4 | 5

export const finishGroup = (place: number): FinishGroup =>
  place <= 3 ? (Math.max(1, place) as FinishGroup) : place <= 8 ? 4 : 5

/** A player's clue values as stored for a day. Null or empty means the site doesn't know. */
export type CluePlayer = {
  id: string
  name: string
  /** The team of their latest Rivals season. */
  team: { name: string; tag: string | null; logo: string | null } | null
  /** Every Rivals team they were on. Teams are per season, so a shared id is a past teammate. */
  teamIds: string[]
  /** Up to three, most played first. */
  agents: string[]
  rank: string | null
  season: number | null
  acs: number | null
  finish: FinishGroup | null
}

/** What the board shows of a guessed player. */
export type GuessView = Omit<CluePlayer, 'teamIds' | 'agents'> & { agent: string | null }

export type Mark = {
  result: 'match' | 'close' | 'miss' | 'unknown'
  /** Where the answer is: 1 is higher, later or better; 0 when there is nothing to point at. */
  direction: 1 | 0 | -1
}

export type GuessRow = { player: GuessView; marks: Mark[] }

export type GameState = {
  /** Central date, `YYYY-MM-DD`. */
  day: string
  number: number
  /** When the next player is up. */
  nextAt: string
  rows: GuessRow[]
  status: 'playing' | 'solved' | 'missed'
  /** Only once the game is over. */
  answer: GuessRow | null
}

export type PlayerStats = {
  played: number
  solved: number
  streak: number
  bestStreak: number
  /** Games solved in 1, 2, … 6 guesses. */
  byGuesses: number[]
  monthPoints: number
}

const UNKNOWN: Mark = { result: 'unknown', direction: 0 }
const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Mark a number clue. `up` is how far above the guess the answer is. */
function markDistance(up: number, isMatch: boolean, isClose: boolean): Mark {
  if (isMatch) return { result: 'match', direction: 0 }
  return { result: isClose ? 'close' : 'miss', direction: up > 0 ? 1 : -1 }
}

export function compare(guess: CluePlayer, answer: CluePlayer): Mark[] {
  const plain = (result: Mark['result']): Mark => ({ result, direction: 0 })

  const team = () => {
    if (!guess.team || !answer.team) return UNKNOWN
    if (sameText(guess.team.name, answer.team.name)) return plain('match')
    return plain(guess.teamIds.some((id) => answer.teamIds.includes(id)) ? 'close' : 'miss')
  }
  const agent = () => {
    const top = guess.agents[0] ? normalizeAgentKey(guess.agents[0]) : ''
    const answerAgents = answer.agents.map(normalizeAgentKey).filter(Boolean)
    if (!top || !answerAgents.length) return UNKNOWN
    if (top === answerAgents[0]) return plain('match')
    return plain(answerAgents.includes(top) ? 'close' : 'miss')
  }
  const rank = () => {
    const [g, a] = [parseRank(guess.rank), parseRank(answer.rank)]
    if (!g || !a) return UNKNOWN
    const sameRank = g.name === a.name
    return markDistance(a.value - g.value, sameRank && g.tier === a.tier, sameRank)
  }
  /** Numbers that match within `match` and are close within `close`. */
  const number = (g: number | null, a: number | null, match: number, close: number) => {
    if (g === null || a === null) return UNKNOWN
    const off = Math.abs(a - g)
    return markDistance(a - g, off <= match, off <= close)
  }
  // Group 1 is the best finish, so the answer is "up" when its group is lower.
  const flipped = (group: number | null) => (group === null ? null : -group)

  return [
    team(),
    agent(),
    rank(),
    number(guess.season, answer.season, 0, 1),
    number(guess.acs, answer.acs, 5, 15),
    number(flipped(guess.finish), flipped(answer.finish), 0, 1),
  ]
}

/** How many clues a player would show as unknown if they were the answer. */
export const unknownClues = (player: CluePlayer) =>
  compare(player, player).filter((m) => m.result === 'unknown').length

const POINTS = [10, 8, 6, 5, 4, 3]

/** Monthly leaderboard points. A finished miss still earns 1; an unfinished game earns none. */
export function pointsFor(game: { solved: boolean; tries: number }): number {
  if (game.solved) return POINTS[game.tries - 1] ?? 0
  return game.tries >= MAX_GUESSES ? 1 : 0
}

const DAY_MS = 86_400_000
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS

/** Lengths of the runs of consecutive days, oldest first, with each run's last day. */
function runs(days: string[]) {
  const out: { last: number; length: number }[] = []
  for (const day of [...new Set(days)].map(dayNumber).sort((a, b) => a - b)) {
    const run = out.at(-1)
    if (run && run.last === day - 1) {
      run.last = day
      run.length++
    } else out.push({ last: day, length: 1 })
  }
  return out
}

/** Days solved in a row up to today, or up to yesterday while today is still open. */
export function currentStreak(solvedDays: string[], today: string): number {
  const run = runs(solvedDays).at(-1)
  return run && run.last >= dayNumber(today) - 1 ? run.length : 0
}

export const bestStreak = (solvedDays: string[]) =>
  Math.max(0, ...runs(solvedDays).map((r) => r.length))

const SQUARES = { match: '🟩', close: '🟨', miss: '⬛', unknown: '⬜' } as const

/** The result to paste into Discord. The angle brackets stop Discord adding a link preview. */
export function shareText(game: {
  number: number
  rows: Pick<GuessRow, 'marks'>[]
  solved: boolean
  streak: number
  url: string
}): string {
  const score = `${game.solved ? game.rows.length : 'X'}/${MAX_GUESSES}`
  const streak = game.solved && game.streak > 0 ? `  🔥 ${game.streak}` : ''
  return [
    `Rivalsdle #${game.number}  ${score}${streak}`,
    ...game.rows.map((row) => row.marks.map((m) => SQUARES[m.result]).join('')),
    `<${game.url}>`,
  ].join('\n')
}
