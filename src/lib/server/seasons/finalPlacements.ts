import { buildPickemSlots, type PickemMatch, type PickemSlot } from '#lib/pickems.ts'
import { getPickemResults, getPublishedPickemContextBySeasonId } from '#lib/server/pickems.ts'
import { loadLegacyBracket } from '#lib/server/seasons/legacyBracket.ts'
import { FIXED_PLAYOFF_PLACEMENTS } from '#lib/server/seasons/fixedPlacements.ts'
import { bracketPlacement, describePlacement } from '#lib/server/leaderboard/playoff-placement.ts'
import { finishLabel } from '#lib/format/finish.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { getSeasonStandingsRanks } from '#lib/server/leaderboard/ranks.ts'
import { finalPlacementsCache as cache } from '#lib/server/seasons/finalPlacementsCache.ts'
import { loadQueuedTeams } from '#lib/server/teams/queued.ts'
import { buildTeamMatcher, getApprovedTeamsForImports } from '#lib/server/imports/matching.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/**
 * Where every team finished a season, for career averages.
 *
 * Playoff teams take their place off the bracket (shared places such as
 * 5th–6th keep the range), with the admin-set winner, runner-up and 3rd laid
 * over it. Every team that missed the bracket ranks below it, in standings
 * order. A season that is not over yet — no winner recorded — has no finishes.
 *
 * A team with neither a bracket result nor a standings rank is left out and
 * named in `unplaced`, so callers can say the season's data is incomplete
 * instead of quietly averaging around it.
 */
export type FinalPlacement = {
  /** First place of the range ("5th" of 5th–6th). */
  start: number
  /** Last place of the range; equal to `start` for an outright finish. */
  end: number
}

export type SeasonFinalPlacements = {
  seasonId: string
  /** False until the season's winner is recorded. */
  finished: boolean
  /** How many approved, non-disbanded teams took part. */
  teamCount: number
  /** How many teams the bracket seeded; 0 when the season has none. */
  bracketSize: number
  placements: Record<string, FinalPlacement>
  /** Teams with no bracket result and no standings rank. */
  unplaced: string[]
}

type SeasonRow = {
  id: string
  code: string | null
  metadata: unknown
  winner_team_id: string | null
  runner_up_team_id: string | null
  third_place_team_id: string | null
  final_leaderboard_batch_id: string | null
}

export { invalidateFinalPlacements } from '#lib/server/seasons/finalPlacementsCache.ts'

type Bracket = { matches: PickemMatch[]; slots: PickemSlot[]; seeded: number }

async function loadBracket(season: Pick<SeasonRow, 'id' | 'metadata'>): Promise<Bracket | null> {
  const ctx = await getPublishedPickemContextBySeasonId(season.id)
  if (ctx.event?.format === 'bracket' && ctx.matches.length > 0) {
    const { linkedResults } = await getPickemResults(ctx.event, ctx.matches)
    const slots = buildPickemSlots(ctx.event, ctx.matches, { picks: {} }, linkedResults)
    return { matches: ctx.matches, slots, seeded: ctx.event.seeds.length }
  }
  const legacy = await loadLegacyBracket(season.metadata)
  return legacy ? { matches: legacy.matches, slots: legacy.slots, seeded: legacy.teamCount } : null
}

async function loadBatchRanks(batchId: string, seasonId: string): Promise<Record<string, number>> {
  const [{ data }, { data: batch }] = await Promise.all([
    supabaseAdmin
      .from('leaderboard_entries')
      .select('team_id, rank')
      .eq('import_batch_id', batchId),
    supabaseAdmin.from('stat_import_batches').select('metadata').eq('id', batchId).maybeSingle(),
  ])
  const ranks: Record<string, number> = {}
  for (const r of (data ?? []) as Array<{ team_id: string | null; rank: number | null }>) {
    if (r.team_id && Number(r.rank) > 0) ranks[r.team_id] = Number(r.rank)
  }
  return fillUnmatchedRanks(ranks, batch?.metadata, seasonId)
}

/**
 * Give back the ranks an import dropped.
 *
 * A standings import that could not match a team skipped its row but kept the
 * name in `unmatched_teams`, in sheet order — and rows are ranked by sheet
 * position, so the ranks missing from the batch belong to those names in the
 * same order. Each name is matched against the season's teams as the importer
 * would now (spacing, accents and small typos forgiven); a name that still
 * matches nothing, or a team that already has a rank, leaves its gap empty.
 */
async function fillUnmatchedRanks(
  ranks: Record<string, number>,
  metadata: unknown,
  seasonId: string
): Promise<Record<string, number>> {
  const raw = (metadata as { unmatched_teams?: unknown } | null)?.unmatched_teams
  const unmatched = Array.isArray(raw) ? raw.map((v) => String(v ?? '').trim()).filter(Boolean) : []
  if (unmatched.length === 0) return ranks

  const taken = new Set(Object.values(ranks))
  const total = taken.size + unmatched.length
  const gaps: number[] = []
  for (let rank = 1; rank <= total; rank++) if (!taken.has(rank)) gaps.push(rank)
  // Gaps that do not line up one-to-one with the names mean the batch was
  // edited since; guessing would misplace teams.
  if (gaps.length !== unmatched.length) return ranks

  const matcher = buildTeamMatcher(await getApprovedTeamsForImports(seasonId))
  unmatched.forEach((name, i) => {
    const team = matcher.byMatchName(name) ?? matcher.byCloseName(name)
    if (team && ranks[team.id] === undefined) ranks[team.id] = gaps[i]
  })
  return ranks
}

async function compute(seasonId: string): Promise<SeasonFinalPlacements> {
  const [{ data: season }, { data: teams }, queued] = await Promise.all([
    supabaseAdmin
      .from('seasons')
      .select(
        'id, code, metadata, winner_team_id, runner_up_team_id, third_place_team_id, final_leaderboard_batch_id'
      )
      .eq('id', seasonId)
      .maybeSingle(),
    supabaseAdmin
      .from('teams')
      .select('id, status')
      .eq('season_id', seasonId)
      .eq('approval_status', 'approved'),
    loadQueuedTeams(),
  ])
  const teamIds = ((teams ?? []) as Array<{ id: string; status: string | null }>)
    .filter((t) => t.status !== 'disbanded' && !queued.has(t.id))
    .map((t) => t.id)
  const empty: SeasonFinalPlacements = {
    seasonId,
    finished: false,
    teamCount: teamIds.length,
    bracketSize: 0,
    placements: {},
    unplaced: [],
  }
  if (!season?.winner_team_id) return empty
  const row = season as SeasonRow

  const placements: Record<string, FinalPlacement> = {}
  const [bracket, ranks] = await Promise.all([
    loadBracket(row),
    // Everyone the bracket did not place ranks below it, in standings order —
    // the pinned final table when the season has one.
    row.final_leaderboard_batch_id
      ? loadBatchRanks(row.final_leaderboard_batch_id, seasonId)
      : getSeasonStandingsRanks(seasonId),
  ])
  const bracketTeams = new Set<string>()
  // A season whose bracket the site cannot draw has its places hard-coded.
  const fixed = bracket ? undefined : FIXED_PLAYOFF_PLACEMENTS[row.code ?? '']
  if (fixed) {
    for (const [teamId, place] of Object.entries(fixed.places)) {
      placements[teamId] = { ...place }
      if (place.start <= fixed.size) bracketTeams.add(teamId)
    }
  }
  if (bracket) {
    for (const slot of bracket.slots) {
      if (slot.teamAId) bracketTeams.add(slot.teamAId)
      if (slot.teamBId) bracketTeams.add(slot.teamBId)
    }
    for (const teamId of bracketTeams) {
      const p = bracketPlacement(bracket.matches, bracket.slots, teamId)
      if (p?.decided) placements[teamId] = { start: p.worstStart, end: p.worstEnd }
    }
  }

  // The recorded results are the authority over whatever the bracket reads.
  const podium: Array<[string | null, number]> = [
    [row.winner_team_id, 1],
    [row.runner_up_team_id, 2],
    [row.third_place_team_id, 3],
  ]
  for (const [teamId, place] of podium) {
    if (!teamId) continue
    placements[teamId] = { start: place, end: place }
    bracketTeams.add(teamId)
  }

  const bracketSize = Math.max(bracket?.seeded ?? fixed?.size ?? 0, bracketTeams.size)
  const rest = teamIds
    .filter((id) => !placements[id] && !bracketTeams.has(id) && ranks[id] !== undefined)
    .sort((a, b) => ranks[a] - ranks[b])
  rest.forEach((teamId, i) => {
    const place = bracketSize + i + 1
    placements[teamId] = { start: place, end: place }
  })

  return {
    seasonId,
    finished: true,
    teamCount: teamIds.length,
    bracketSize,
    placements,
    unplaced: teamIds.filter((id) => !placements[id]),
  }
}

export function loadSeasonFinalPlacements(seasonId: string): Promise<SeasonFinalPlacements> {
  return cache.wrap(seasonId, () => compute(seasonId))
}

export type TeamPlayoffResult = {
  /** "Champion", "5th–6th", or "Top 3 locked" while the team is still in. */
  label: string
  champion: boolean
}

/**
 * How a team did in its season's playoffs: its final place once the season is
 * over or it is knocked out, otherwise the place it has locked so far. Null for
 * a team that missed the bracket, and until the bracket has its first result.
 */
export async function loadTeamPlayoffResult(
  seasonId: string,
  teamId: string
): Promise<TeamPlayoffResult | null> {
  const final = await loadSeasonFinalPlacements(seasonId)
  if (final.finished) {
    const place = final.placements[teamId]
    if (!place || place.start > final.bracketSize) return null
    return { label: finishLabel(place)!, champion: place.end === 1 }
  }

  const bracket = (await publicDataCache.wrap(`live-bracket:${seasonId}`, async () => {
    const { data: season } = await supabaseAdmin
      .from('seasons')
      .select('id, metadata')
      .eq('id', seasonId)
      .maybeSingle()
    return season ? loadBracket(season) : null
  })) as Bracket | null
  if (!bracket?.slots.some((slot) => slot.winnerId)) return null

  const place = bracketPlacement(bracket.matches, bracket.slots, teamId)
  if (!place) return null
  return {
    label: place.decided
      ? finishLabel({ start: place.worstStart, end: place.worstEnd })!
      : describePlacement(place),
    champion: place.decided && place.worstEnd === 1,
  }
}

/** The number a shared finish averages as: 5th–6th counts as 5.5. */
export function placementValue(p: FinalPlacement): number {
  return (p.start + p.end) / 2
}
