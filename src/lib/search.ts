/** Site-wide quick search: the index the server sends and the matcher that filters it. */

export type SearchPlayer = {
  /** Profile id, the /players/[id] param. */
  id: string
  name: string
  /** Every approved Riot ID (name and name#tag), so a search by an alt still finds them. */
  riotIds: string[]
  avatarUrl: string | null
  /** Their most recent team, for the subtitle. */
  team: string | null
  teamSeason: string | null
  /**
   * Their team in each season they played, for the season filter. Optional
   * because a cached index from before this field existed lacks it.
   */
  history?: { team: string; season: string }[]
}

export type SearchTeam = {
  id: string
  name: string
  tag: string | null
  logoUrl: string | null
  season: string | null
  seasonStartsOn: string | null
  /** Belongs to an external event, which the site hides unless the viewer opts in. */
  external: boolean
}

export type SearchIndex = { players: SearchPlayer[]; teams: SearchTeam[] }

/** What the search looks for. */
export type SearchKind = 'all' | 'players' | 'teams'

export type SearchResults = {
  players: SearchPlayer[]
  teams: SearchTeam[]
  /** The season the results are filtered to ("Rivals Season 4"), or null for every season. */
  season: string | null
}

/** Lowercase, strip accents and drop anything that isn't a letter, digit or '#'. */
export function normalizeSearch(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}#]+/gu, ' ')
    .trim()
}

const normalized = new Map<string, string>()

/** `normalizeSearch` for names in the index, which every keystroke compares again. */
function normalizeName(name: string): string {
  let value = normalized.get(name)
  if (value === undefined) normalized.set(name, (value = normalizeSearch(name)))
  return value
}

/**
 * How well `query` matches `candidate`, both already normalized: 3 for an
 * exact match, 2 for a prefix, 1 for the start of a later word, 0.5 for
 * anywhere inside, 0 for no match.
 */
function scoreText(candidate: string, query: string): number {
  if (!candidate) return 0
  if (candidate === query) return 3
  if (candidate.startsWith(query)) return 2
  if (candidate.includes(` ${query}`)) return 1
  if (candidate.includes(query)) return 0.5
  return 0
}

function bestScore(candidates: Array<string | null | undefined>, query: string): number {
  let best = 0
  for (const candidate of candidates) {
    if (!candidate) continue
    best = Math.max(best, scoreText(normalizeName(candidate), query))
    if (best === 3) break
  }
  return best
}

function topBy<T>(items: T[], score: (item: T) => number, limit: number): T[] {
  return items
    .map((item, order) => ({ item, order, score: score(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.item)
}

/** "season 4", "season4" or "s4" as whole words, in normalized text. */
const SEASON_PATTERN = /(?:^| )(?:rivals )?(?:season ?|s)(\d+)(?= |$)/

function seasonNumber(normalizedText: string): number | null {
  const match = SEASON_PATTERN.exec(normalizedText)
  return match ? Number(match[1]) : null
}

/** The Rivals season a query names and the text left over, or null when no such season has teams. */
function namedSeason(teams: SearchTeam[], query: string): { season: string; rest: string } | null {
  const wanted = seasonNumber(query)
  if (wanted === null) return null
  const season = teams.find(
    (team) => !team.external && team.season && seasonNumber(normalizeName(team.season)) === wanted
  )?.season
  if (!season) return null
  const rest = query.replace(SEASON_PATTERN, ' ').trim()
  return { season, rest: rest === 'team' || rest === 'teams' ? '' : rest }
}

/** Every season with teams, in the index's newest-first order, for the season picker. */
export function searchSeasons(index: SearchIndex, includeExternal = false): string[] {
  const seasons = new Set<string>()
  for (const team of index.teams) {
    if (team.season && (includeExternal || !team.external)) seasons.add(team.season)
  }
  return [...seasons]
}

function scorePlayer(player: SearchPlayer, query: string): number {
  const nameScore = scoreText(normalizeName(player.name), query)
  // The small bonus breaks ties toward the name people know them by.
  return Math.max(nameScore ? nameScore + 0.1 : 0, bestScore(player.riotIds, query))
}

/**
 * Filter the index for a query. A player's display name outranks a match on
 * one of their Riot IDs; teams keep the index's newest-season-first order
 * among equal matches, and a name that recurs across seasons shows each one.
 *
 * A season comes from `options.season` or from the query itself ("season 4
 * ace"). It lists all of that season's matches, ignoring the limit, and with
 * no other text it lists the whole season: its teams, or its players when
 * `kind` is 'players'.
 */
export function searchIndex(
  index: SearchIndex,
  rawQuery: string,
  options: {
    includeExternal?: boolean
    limit?: number
    kind?: SearchKind
    /** A season label from `searchSeasons`. */
    season?: string | null
  } = {}
): SearchResults {
  const query = normalizeSearch(rawQuery)
  const kind = options.kind ?? 'all'
  const limit = options.limit ?? (kind === 'all' ? 6 : 20)
  const named = options.season ? null : namedSeason(index.teams, query)
  const season = options.season || named?.season || null
  const text = named ? named.rest : query
  if (!text && !season) return { players: [], teams: [], season: null }

  let players: SearchPlayer[] = []
  if (kind !== 'teams') {
    const inSeason = (player: SearchPlayer) =>
      player.history?.find((entry) => entry.season === season)
    players = topBy(
      index.players,
      (player) => {
        // A typed season may also just be part of someone's name.
        const literal = named ? scorePlayer(player, query) : 0
        if (season && !inSeason(player)) return literal
        if (!text) return kind === 'players' ? 1 : literal
        return Math.max(literal, scorePlayer(player, text))
      },
      season && kind === 'players' ? Infinity : limit
    )
    if (season) {
      // Show the team they played for that season, not their latest.
      players = players.map((player) => {
        const entry = inSeason(player)
        return entry ? { ...player, team: entry.team, teamSeason: entry.season } : player
      })
    }
  }

  let teams: SearchTeam[] = []
  if (kind !== 'players') {
    teams = index.teams.filter(
      (team) => (options.includeExternal || !team.external) && (!season || team.season === season)
    )
    if (season) teams.sort((a, b) => a.name.localeCompare(b.name))
    if (text) {
      teams = topBy(
        teams,
        (team) => bestScore([team.name, team.tag], text),
        season ? Infinity : limit
      )
    }
  }

  return { players, teams, season }
}
