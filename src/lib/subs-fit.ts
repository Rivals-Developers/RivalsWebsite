// Whether a sub can play one match for a team, shared by the page and the server.
import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
import { checkLineup, MIN_TEAM_PLAYERS, type TeamLimits } from '#lib/team-balance.ts'

export type PlayerStats = { acs: number | null; kd: number | null; maps: number }

/** What a captain compares players on. */
export type PlayerFacts = {
  name: string
  riotId: string | null
  rank: string | null
  peakRank: string | null
  /** The rank is from an earlier season's signup. */
  oldRank: boolean
  /** Null until the season's ratings are released, or when there is no rank to work one out from. */
  rating: number | null
  /** No approved rating this season: worked out from their rank, so an admin has to confirm it. */
  estimated: boolean
  /** Counts toward the Immortal-level limit; false until ratings are released. */
  high: boolean
  /** Counts toward the most Immortals on the field; false until ratings are released. */
  immortal: boolean
  season: PlayerStats | null
  allTime: PlayerStats | null
  /** Most played this season first. */
  agents: string[]
  /** Most played this season, or ever if they haven't played this season; their portrait. */
  mainAgent: string | null
}

/** A roster spot that can play. `id` is the spot's own, as some have no profile. */
export type RosterPlayer = PlayerFacts & { id: string; profileId: string | null }

export type TeamMatch = { scheduledAt: string; bestOf: number; opponent: string }

type Rated = Pick<RosterPlayer, 'name' | 'rating' | 'high' | 'immortal'>

/** The four who play alongside the sub, or what is still missing to know them. */
export type Lineup<P extends { id: string } = RosterPlayer> =
  | { status: 'ready'; others: P[] }
  | { status: 'pick-out' }
  | { status: 'pick-playing' }
  /** Fewer than five on the roster, which the league doesn't allow. */
  | { status: 'short' }

const OTHERS = MIN_TEAM_PLAYERS - 1

export function lineupOf<P extends { id: string }>(
  roster: P[],
  outId: string,
  playingIds: string[]
): Lineup<P> {
  if (roster.length < MIN_TEAM_PLAYERS) return { status: 'short' }
  if (!roster.some((p) => p.id === outId)) return { status: 'pick-out' }
  const rest = roster.filter((p) => p.id !== outId)
  const others = rest.length === OTHERS ? rest : rest.filter((p) => playingIds.includes(p.id))
  return others.length === OTHERS ? { status: 'ready', others } : { status: 'pick-playing' }
}

/** `no` can't be asked; `unsure` can, once an admin has looked. */
export type Fit = {
  kind: 'yes' | 'unsure' | 'no'
  text: string
  /** The reason in a word or two, for tight spots. */
  tag: string
}

/** Allow an hour a map: a best of 3 blocks three hours. */
const endOf = (match: Pick<TeamMatch, 'scheduledAt' | 'bestOf'>) =>
  Date.parse(match.scheduledAt) + match.bestOf * 60 * 60_000

function clash(
  teamMatches: TeamMatch[],
  match: Pick<TeamMatch, 'scheduledAt' | 'bestOf'>
): string | null {
  const own = teamMatches.find(
    (m) => Date.parse(m.scheduledAt) < endOf(match) && Date.parse(match.scheduledAt) < endOf(m)
  )
  if (!own) return null
  const time = new Date(own.scheduledAt).toLocaleTimeString('en-US', {
    timeZone: LEAGUE_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
  })
  return `Their team plays ${own.opponent} at ${time} CT.`
}

function overTag(total: number, { minTotal, maxTotal }: TeamLimits): string {
  if (total > maxTotal) return `Over, ${total.toFixed(2)}`
  if (total < minTotal) return `Under, ${total.toFixed(2)}`
  return 'Over a limit'
}

function ratingFit(
  sub: Rated & Pick<PlayerFacts, 'estimated'>,
  others: Rated[],
  limits: TeamLimits
): Fit {
  const unrated = others.filter((p) => p.rating === null).map((p) => p.name)
  if (unrated.length) {
    const who = new Intl.ListFormat('en-US').format(unrated)
    return {
      kind: 'unsure',
      tag: 'Can’t check',
      text: `Can’t check the fit: ${who} ${unrated.length === 1 ? 'has' : 'have'} no rating. Tell an admin.`,
    }
  }
  if (sub.rating === null) {
    return { kind: 'unsure', tag: 'No rating', text: 'No rating. Check with an admin.' }
  }

  const five = [...others, sub].map((p) => ({ ...p, rating: p.rating! }))
  const { total, problems } = checkLineup(five, limits)
  const reasons = problems.map((p) => `${p.heading} ${p.text}`).join(' ')
  if (sub.estimated) {
    return {
      kind: 'unsure',
      tag: `Estimate, ${total.toFixed(2)}`,
      text: `${reasons || `Total rating ${total.toFixed(2)} fits.`} Their rating is an estimate, so check with an admin.`,
    }
  }
  return reasons
    ? { kind: 'no', tag: overTag(total, limits), text: reasons }
    : {
        kind: 'yes',
        tag: `Fits, ${total.toFixed(2)}`,
        text: `Total rating ${total.toFixed(2)} fits.`,
      }
}

/**
 * Whether the sub can play this match, with the exact reason when not. Null
 * while there is nothing to say yet: no lineup picked, or ratings (and so
 * `limits`) not released.
 */
export function fitOf(
  sub: Rated & Pick<PlayerFacts, 'estimated'> & { teamMatches: TeamMatch[] },
  match: Pick<TeamMatch, 'scheduledAt' | 'bestOf'>,
  lineup: Lineup<Rated & { id: string }>,
  limits: TeamLimits | null
): Fit | null {
  let fit: Fit | null = null
  if (limits && lineup.status === 'ready') fit = ratingFit(sub, lineup.others, limits)
  else if (limits && lineup.status === 'short') {
    fit = {
      kind: 'unsure',
      tag: 'Can’t check',
      text: `Can’t check the fit: your roster has fewer than ${MIN_TEAM_PLAYERS} players. Tell an admin.`,
    }
  }
  const busy = clash(sub.teamMatches, match)
  if (!busy) return fit
  return { kind: 'no', tag: 'Busy', text: fit?.kind === 'no' ? `${busy} ${fit.text}` : busy }
}

/** What the captain still has to pick before asking anyone, or null. */
export function missingPick(lineup: Lineup<{ id: string }>, limits: TeamLimits | null) {
  if (!limits) return null
  if (lineup.status === 'pick-out') return 'Pick who’s out first.'
  if (lineup.status === 'pick-playing') return `Pick the ${OTHERS} who are playing first.`
  return null
}

/** The sub these four could play with, for when nobody listed fits. */
export function neededSub(others: Omit<Rated, 'name'>[], limits: TeamLimits): string {
  const four = others.map((p) => ({ ...p, rating: p.rating ?? 0 }))
  const { total, highTotal, immortals } = checkLineup(four, limits)
  // Floats: 99 - 76.1 is a hair under 22.9.
  const left = (max: number, used: number) => Math.round((max - used) * 100) / 100
  const least = Math.max(0, left(limits.minTotal, total))
  const most = left(limits.maxTotal, total)
  const mostHigh = left(limits.maxHighTotal, highTotal)
  if (most <= 0 || mostHigh < 0 || immortals > limits.maxImmortals)
    return 'The other four are already over a limit, so no sub can fit.'

  let text = `You need a sub rated ${least.toFixed(2)} to ${most.toFixed(2)}`
  if (immortals === limits.maxImmortals) text += ' who hasn’t peaked Immortal'
  if (mostHigh < least)
    text += `${immortals === limits.maxImmortals ? ' and' : ' who'} isn’t Immortal-level`
  else if (mostHigh < most) text += `, or up to ${mostHigh.toFixed(2)} if they’re Immortal-level`
  return `${text}.`
}

const FIT_ORDER = { yes: 0, unsure: 1, no: 2 }

/** Subs who fit, then the unsure ones, then the rest; highest rating first in each. */
export function byFit(
  a: { fit: Fit | null; sub: Pick<PlayerFacts, 'rating'> },
  b: { fit: Fit | null; sub: Pick<PlayerFacts, 'rating'> }
): number {
  const order = (fit: Fit | null) => (fit ? FIT_ORDER[fit.kind] : 1)
  return order(a.fit) - order(b.fit) || (b.sub.rating ?? -1) - (a.sub.rating ?? -1)
}
