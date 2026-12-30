import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  combinePickemSeasonTotals,
  normalizePickemFormat,
  type PickemFormat,
} from '#lib/pickems.ts'
import {
  getPickemResults,
  getPublishedPickemContextBySeasonId,
  listPickemPublicSubmissions,
  type PickemContext,
} from '#lib/server/pickems.ts'
import { loadPredictionBoard } from '#lib/server/predictions.ts'

/**
 * The final standings of one pick'em, for the Discord "Final" announcement and
 * its image. Kept out of `og/pickem-card.ts`, which loads the image libraries:
 * the announcement code is on dozens of routes that never draw one.
 */

export type PickemFinalEntry = { rank: number; name: string; score: number }

export type PickemFinalData = {
  eventId: string
  seasonId: string
  seasonCode: string
  seasonName: string
  title: string
  format: PickemFormat
  status: string
  winners: PickemFinalEntry[]
  /** The top of the leaderboard, ties included, at least five rows when there are that many players. */
  board: PickemFinalEntry[]
  players: number
}

const MIN_SHOWN = 5
const MAX_SHOWN = 8

/** Rows to show: the top five, plus anyone tied with fifth, capped at eight. */
export function topOfBoard(ranked: PickemFinalEntry[]): PickemFinalEntry[] {
  if (ranked.length <= MIN_SHOWN) return ranked
  const cutoff = ranked[MIN_SHOWN - 1].rank
  return ranked.filter((e, i) => i < MIN_SHOWN || e.rank === cutoff).slice(0, MAX_SHOWN)
}

type Standings = { ranked: PickemFinalEntry[]; players: number }

async function predictionStandings(ctx: PickemContext): Promise<Standings> {
  const board = await loadPredictionBoard(ctx)
  return {
    ranked: board
      .filter((e) => e.points > 0)
      .map((e) => ({ rank: e.rank, name: e.user.name, score: e.points })),
    players: board.length,
  }
}

async function pickStandings(ctx: PickemContext): Promise<Standings> {
  const submissions = await listPickemPublicSubmissions(
    ctx.event!.id,
    ctx.matches,
    getPickemResults(ctx.event!, ctx.matches).then((r) => r.actualWinners)
  )
  // One board: this gives the shared ranking (ties share a rank, earlier entries first).
  const ranked = combinePickemSeasonTotals([submissions])
    .filter((e) => e.score > 0)
    .map((e) => ({ rank: e.rank, name: e.user.name, score: e.score }))
  return { ranked, players: submissions.length }
}

/** The final standings of a pick'em event, or null for an unknown or unpublished one. */
export async function loadPickemFinal(eventId: string): Promise<PickemFinalData | null> {
  const { data: row } = await supabaseAdmin
    .from('pickem_events')
    .select('id, season_id, format')
    .eq('id', eventId)
    .maybeSingle()
  if (!row) return null
  const ctx = await getPublishedPickemContextBySeasonId(
    row.season_id as string,
    normalizePickemFormat(row.format)
  )
  if (!ctx.event || ctx.event.id !== eventId) return null

  const { ranked, players } = ctx.event.rolling
    ? await predictionStandings(ctx)
    : await pickStandings(ctx)

  return {
    eventId,
    seasonId: ctx.season.id,
    seasonCode: ctx.season.code,
    seasonName: ctx.season.name.replace(/\s+/g, ' '),
    title:
      ctx.event.title?.trim() ||
      `${ctx.season.name} ${ctx.event.rolling ? 'Predictions' : 'Pick’em'}`,
    format: ctx.event.format,
    status: ctx.event.status,
    winners: ranked.filter((e) => e.rank === 1),
    board: topOfBoard(ranked),
    players,
  }
}
