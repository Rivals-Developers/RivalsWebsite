import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { combinePickemSeasonTotals, normalizePickemFormat } from '#lib/pickems.ts'
import {
  getPickemResults,
  getPublishedPickemContextBySeasonId,
  listPickemPublicSubmissions,
} from '#lib/server/pickems.ts'
import { listRollingSubmissions } from '#lib/server/rolling-pickems.ts'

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

  const submissions = ctx.event.rolling
    ? await listRollingSubmissions(ctx)
    : await listPickemPublicSubmissions(
        ctx.event.id,
        ctx.matches,
        getPickemResults(ctx.event, ctx.matches).then((r) => r.actualWinners)
      )
  // One board: this gives the shared ranking (ties share a rank, earlier entries first).
  const ranked = combinePickemSeasonTotals([submissions])
    .filter((e) => e.score > 0)
    .map((e) => ({ rank: e.rank, name: e.user.name, score: e.score }))

  return {
    eventId,
    seasonId: ctx.season.id,
    seasonCode: ctx.season.code,
    seasonName: ctx.season.name.replace(/\s+/g, ' '),
    title: ctx.event.title?.trim() || `${ctx.season.name} Pick’em`,
    status: ctx.event.status,
    winners: ranked.filter((e) => e.rank === 1),
    board: topOfBoard(ranked),
    players: submissions.length,
  }
}
