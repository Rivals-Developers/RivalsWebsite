import type { SeasonBracket } from '#lib/server/seasons/bracket.ts'
import type { StageBracketData, StageTabKey } from '#lib/seasons/stage-brackets.ts'

/**
 * One week of everything after the regular season (both Swiss stages, the LCQ, the Grudge Match
 * and the playoff bracket), for the Monday Discord post. Pure: it reads the brackets the
 * /leaderboard page draws, so the post and the page always agree.
 */

export type PostSeasonResult = {
  /** "Round 1", "Semifinals", "Upper QF 2"; null when the stage is a single match. */
  round: string | null
  teamAId: string | null
  teamBId: string | null
  scoreA: number | null
  scoreB: number | null
  winnerId: string
  forfeit: boolean
}

export type PostSeasonStage = {
  key: StageTabKey
  results: PostSeasonResult[]
  /** What the stage has settled so far, such as a seed or a Grudge Match place. */
  outcomes: Array<{ label: string; teamIds: string[] }>
}

export type PostSeasonUpcoming = {
  key: StageTabKey
  round: string | null
  teamAId: string | null
  teamBId: string | null
  at: string
}

export type PostSeasonWeek = {
  /** Stages with a result in the week, in playing order. */
  stages: PostSeasonStage[]
  /** Matches with a time in the week ahead, soonest first. */
  upcoming: PostSeasonUpcoming[]
}

type Series = Omit<PostSeasonResult, 'winnerId'> & { winnerId: string | null; at: string | null }
type Stage = { key: StageTabKey; series: Series[]; outcomes: PostSeasonStage['outcomes'] }

const FINAL_SLOT = 'grand_final'

/** What an outcome box on the bracket means, written for a post. */
function outcomeLabel(label: string): string {
  if (label === 'Playoffs, seed 8') return 'Into playoffs as seed 8'
  if (label === 'Grudge Match') return 'To the Grudge Match'
  return label
}

function fromStage(stage: StageBracketData): Stage {
  const outcomes = new Map<string, string[]>()
  for (const { label, teamId } of stage.outcomes) {
    if (!teamId) continue
    const text = outcomeLabel(label)
    outcomes.set(text, [...(outcomes.get(text) ?? []), teamId])
  }
  return {
    key: stage.key,
    series: stage.rounds.flatMap((round) =>
      round.slots.map((slot) => ({
        round: stage.layout === 'single' ? null : round.name,
        teamAId: slot.teamAId,
        teamBId: slot.teamBId,
        scoreA: slot.scoreA,
        scoreB: slot.scoreB,
        winnerId: slot.winnerId,
        forfeit: slot.forfeit,
        at: slot.at,
      }))
    ),
    outcomes: [...outcomes].map(([label, teamIds]) => ({ label, teamIds })),
  }
}

function fromPlayoffs({ slots, series }: SeasonBracket): Stage {
  const champion = slots.find((slot) => slot.id === FINAL_SLOT)?.winnerId
  return {
    key: 'playoffs',
    series: slots.map((slot) => ({
      round: slot.label,
      teamAId: slot.teamAId,
      teamBId: slot.teamBId,
      scoreA: series[slot.id]?.a ?? null,
      scoreB: series[slot.id]?.b ?? null,
      winnerId: slot.winnerId,
      forfeit: series[slot.id]?.forfeit ?? false,
      at: series[slot.id]?.at ?? null,
    })),
    outcomes: champion ? [{ label: 'Champions', teamIds: [champion] }] : [],
  }
}

/** Results from the `weekMs` before `now`, and matches in the `weekMs` after it. */
export function postSeasonWeek(
  stageBrackets: StageBracketData[],
  bracket: SeasonBracket | null,
  now: number,
  weekMs: number
): PostSeasonWeek {
  const all = [...stageBrackets.map(fromStage), ...(bracket ? [fromPlayoffs(bracket)] : [])]
  const time = (s: Series) => (s.at ? Date.parse(s.at) : NaN)

  const stages = all.flatMap(({ key, series, outcomes }) => {
    const results = series
      .filter((s) => s.winnerId && time(s) >= now - weekMs && time(s) < now)
      .sort((a, b) => time(a) - time(b))
      .map(({ at: _at, ...result }) => ({ ...result, winnerId: result.winnerId! }))
    return results.length > 0 ? [{ key, results, outcomes }] : []
  })

  const upcoming = all
    .flatMap(({ key, series }) =>
      series
        .filter((s) => !s.winnerId && time(s) >= now && time(s) < now + weekMs)
        .map(({ round, teamAId, teamBId, at }) => ({ key, round, teamAId, teamBId, at: at! }))
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))

  return { stages, upcoming }
}
