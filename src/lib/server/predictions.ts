import { error } from '@sveltejs/kit'

import {
  EMPTY_POOL,
  buildPools,
  multiplier,
  pointsGiven,
  poolShare,
  predictionProblem,
  rankPredictions,
  settle,
  walletOf,
  type MatchOdds,
  type Pool,
  type Prediction,
  type PredictionBoardEntry,
  type Side,
} from '#lib/predictions.ts'
import type { RollingSlot } from '#lib/rolling-pickems.ts'
import { publicDataCache } from '#lib/server/cache.ts'
import { getPickemContextBySeasonId, type PickemContext } from '#lib/server/pickems.ts'
import { loadRollingSeason, loadRollingSlots } from '#lib/server/rolling-fixtures.ts'
import { loadEntries, loadOwnTeamIds, requireRolling } from '#lib/server/rolling-pickems.ts'
import { fetchAllRowsByKeyResult } from '#lib/server/supabase/fetch-all.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

/** Loading, settling and saving predictions. The rules are in `#lib/predictions.ts`. */

type Row = {
  id: string
  profile_id: string
  slot_key: string
  team_id: string
  points: number
  placed_at: string
  profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
}

type Player = { user: { id: string; name: string }; predictions: Prediction[] }

async function loadPlayers(eventId: string): Promise<Player[]> {
  const { data, error: loadError } = await fetchAllRowsByKeyResult<Row>(
    () =>
      supabaseAdmin
        .from('match_predictions')
        .select('id, profile_id, slot_key, team_id, points, placed_at, profiles (display_name)')
        .eq('event_id', eventId) as never
  )
  if (loadError) throw error(500, 'Failed to load predictions')
  const players = new Map<string, Player>()
  for (const row of data) {
    const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles
    const player = players.get(row.profile_id) ?? {
      user: { id: row.profile_id, name: profile?.display_name?.trim() || 'User' },
      predictions: [],
    }
    player.predictions.push({
      slotKey: row.slot_key,
      teamId: row.team_id,
      points: row.points,
      placedAt: row.placed_at,
    })
    players.set(row.profile_id, player)
  }
  return [...players.values()]
}

const isRegular = (slot: RollingSlot) => slot.kind !== 'stage'

/** Everything about a season's predictions, as it stands right now. */
async function loadGame(ctx: PickemContext) {
  const [season, players] = await Promise.all([loadRollingSeason(ctx), loadPlayers(ctx.event!.id)])
  const slots = season.slots.filter(isRegular)
  return {
    slots,
    allSlots: season.slots,
    players,
    pools: buildPools(
      slots,
      players.flatMap((p) => p.predictions)
    ),
    given: pointsGiven(season.schedule, season.startsOn, Date.now()),
  }
}

type Game = Awaited<ReturnType<typeof loadGame>>

export type PredictionBoards = {
  total: PredictionBoardEntry[]
  /** Points won or lost that week. Newest week first. */
  weeks: Array<{ week: number; entries: PredictionBoardEntry[] }>
}

function buildBoards({ slots, players, pools, given }: Game): PredictionBoards {
  const total = players.map(({ user, predictions }) => {
    const { total: points, won, decided } = walletOf(slots, pools, predictions, given)
    return { user, points, won, decided }
  })
  const weeks = [...new Set(slots.map((s) => s.week))]
    .filter((w): w is number => w !== null)
    .sort((a, b) => b - a)
  return {
    total: rankPredictions(total),
    weeks: weeks.map((week) => {
      const within = slots.filter((s) => s.week === week)
      const keys = new Set(within.map((s) => s.key))
      const entries = players.map(({ user, predictions }) => {
        const own = predictions.filter((p) => keys.has(p.slotKey))
        const { total: points, won, decided } = walletOf(within, pools, own, 0)
        return { user, points, won, decided }
      })
      return { week, entries: rankPredictions(entries.filter((e) => e.decided > 0)) }
    }),
  }
}

/** What everyone sees. Who predicted what is not in it: that loads one person at a time. */
export async function loadPredictionDisplay(ctx: PickemContext) {
  const game = await loadGame(ctx)
  const { allSlots, pools, given } = game
  return { slots: allSlots, pools, given, boards: buildBoards(game) }
}

/** The leaderboard alone, for the final announcement. */
export async function loadPredictionBoard(ctx: PickemContext): Promise<PredictionBoardEntry[]> {
  return buildBoards(await loadGame(ctx)).total
}

export async function loadPredictionsOf(eventId: string, profileId: string): Promise<Prediction[]> {
  const { data, error: loadError } = await supabaseAdmin
    .from('match_predictions')
    .select('slot_key, team_id, points, placed_at')
    .eq('event_id', eventId)
    .eq('profile_id', profileId)
  if (loadError) throw error(500, 'Failed to load predictions')
  return (data ?? []).map((row) => ({
    slotKey: row.slot_key as string,
    teamId: row.team_id as string,
    points: row.points as number,
    placedAt: row.placed_at as string,
  }))
}

/** Someone's predictions on matches that have started. The rest stay hidden, even from admins. */
export async function loadRevealedPredictions(
  seasonId: string,
  profileId: string
): Promise<Prediction[]> {
  const ctx = await requireRolling(seasonId)
  const [{ slots }, predictions] = await Promise.all([
    loadRollingSeason(ctx),
    loadPredictionsOf(ctx.event!.id, profileId),
  ])
  const started = new Set(slots.filter((s) => s.state !== 'open').map((s) => s.key))
  return predictions.filter((p) => started.has(p.slotKey))
}

/** Save, change or clear (null team) one prediction, checked against the matches right now. */
export async function savePrediction(input: {
  seasonId: string
  profileId: string
  slotKey: string
  teamId: string | null
  points: number
}): Promise<{ prediction: Prediction | null; pool: Pool }> {
  const { seasonId, profileId, slotKey, teamId, points } = input
  const ctx = await requireRolling(seasonId)
  const event = ctx.event!
  if (event.status !== 'open') throw error(400, 'Predictions are closed')

  const [game, ownTeamIds] = await Promise.all([loadGame(ctx), loadOwnTeamIds(seasonId, profileId)])
  const { allSlots, slots, players, pools, given } = game
  const mine = players.find((p) => p.user.id === profileId)?.predictions ?? []
  const byKey = new Map(slots.map((s) => [s.key, s]))
  const before = mine.find((p) => p.slotKey === slotKey)
  const wallet = walletOf(slots, pools, mine, given)

  const slot = allSlots.find((s) => s.key === slotKey)
  const spendable = wallet.available + (before?.points ?? 0)
  const problem = predictionProblem(slot, teamId, points, ownTeamIds, spendable)
  if (problem) throw error(400, problem)

  const settled = mine
    .filter((p) => settle(byKey.get(p.slotKey), p, pools[p.slotKey]).result !== 'open')
    .map((p) => p.slotKey)
  const { data: saved, error: saveError } = await supabaseAdmin.rpc('save_match_prediction', {
    p_event_id: event.id,
    p_profile_id: profileId,
    p_slot_key: slotKey,
    p_team_id: teamId,
    p_points: points,
    p_budget: wallet.total,
    p_settled: settled,
  })
  if (saveError) {
    console.error('Failed to save a prediction:', saveError)
    throw error(500, 'Failed to save your prediction')
  }
  // Another tab got there first.
  if (!saved) throw error(400, 'You don’t have that many points left. Reload the page.')

  const prediction = teamId ? { slotKey, teamId, points, placedAt: new Date().toISOString() } : null
  const everyone = players.flatMap((p) =>
    p.user.id === profileId ? p.predictions.filter((own) => own !== before) : p.predictions
  )
  if (prediction) everyone.push(prediction)
  return { prediction, pool: buildPools([slot!], everyone)[slotKey] ?? EMPTY_POOL }
}

/**
 * After a match is posted: if it took over the predictions of one that was deleted or cancelled,
 * drop those whose points went on something else in the meantime. Those stay refunded.
 * `reinstated` checks a match that was itself cancelled and is back.
 *
 * Never throws: the match is already saved.
 */
export async function dropOverspentPredictions(
  matchId: string,
  { reinstated = false } = {}
): Promise<void> {
  try {
    const { data: match, error: matchError } = await supabaseAdmin
      .from('matches')
      .select('season_id, carried_from:metadata->carried_from')
      .eq('id', matchId)
      .maybeSingle()
    if (matchError) throw new Error(matchError.message)
    if (!match?.season_id || !(match.carried_from || reinstated)) return

    const ctx = await getPickemContextBySeasonId(match.season_id as string, 'matchups')
    if (!ctx.event?.rolling) return
    const { slots, players, pools, given } = await loadGame(ctx)
    // An assigned matchup never gave its points back.
    const slot = slots.find((s) => s.matchId === matchId && s.kind === 'free')
    if (!slot) return

    for (const { user, predictions } of players) {
      const own = predictions.find((p) => p.slotKey === slot.key)
      if (!own) continue
      const { result, returned } = settle(slot, own, pools[slot.key])
      // What they had left before any win on this match.
      const left = walletOf(slots, pools, predictions, given).available - returned
      if (result === 'refunded' || left >= 0) continue
      const { error: dropError } = await supabaseAdmin
        .from('match_predictions')
        .delete()
        .eq('event_id', ctx.event.id)
        .eq('profile_id', user.id)
        .eq('slot_key', slot.key)
        // Not one they have saved again since.
        .eq('placed_at', own.placedAt)
      if (dropError) throw new Error(dropError.message)
    }
  } catch (err) {
    console.error('Failed to check the predictions a match took over:', matchId, err)
  }
}

/** Who plays along but has nothing on this match, while it can still be predicted or picked. */
export async function loadMissingPickers(
  seasonId: string,
  matchId: string
): Promise<{ seasonCode: string; stage: string | null; profileIds: string[] } | null> {
  const ctx = await getPickemContextBySeasonId(seasonId, 'matchups')
  if (!ctx.event?.rolling || ctx.event.status !== 'open') return null
  const [slots, entries, players] = await Promise.all([
    loadRollingSlots(ctx),
    loadEntries(ctx.event.id),
    loadPlayers(ctx.event.id),
  ])
  const slot = slots.find((s) => s.matchId === matchId)
  if (slot?.state !== 'open' || !slot.counts) return null
  const done = new Set(
    slot.kind === 'stage'
      ? entries.filter((e) => e.payload.picks[slot.key]).map((e) => e.user.id)
      : players
          .filter((p) => p.predictions.some((own) => own.slotKey === slot.key))
          .map((p) => p.user.id)
  )
  const everyone = new Set([...entries, ...players].map((p) => p.user.id))
  return {
    seasonCode: ctx.season.code,
    stage: slot.kind === 'stage' ? slot.groupKey : null,
    profileIds: [...everyone].filter((id) => !done.has(id)),
  }
}

/** Odds on every regular season match still to finish, by match id. */
async function loadOdds(): Promise<Record<string, MatchOdds>> {
  const { data, error: eventError } = await supabaseAdmin
    .from('pickem_events')
    .select('season_id')
    .eq('format', 'matchups')
    .in('status', ['open', 'locked'])
    .not('config->rolling', 'is', null)
  if (eventError) throw new Error(eventError.message)
  const seasons = await Promise.all((data ?? []).map((row) => oddsOf(row.season_id as string)))
  return Object.assign({}, ...seasons)
}

async function oddsOf(seasonId: string): Promise<Record<string, MatchOdds>> {
  const ctx = await getPickemContextBySeasonId(seasonId, 'matchups')
  if (!ctx.event?.rolling) return {}
  const { slots, pools } = await loadGame(ctx)
  const odds: Record<string, MatchOdds> = {}
  for (const slot of slots) {
    if (!slot.matchId || !slot.counts) continue
    if (slot.state !== 'open' && slot.state !== 'locked') continue
    const pool = pools[slot.key] ?? EMPTY_POOL
    const line = (side: Side) => ({
      multiplier: multiplier(pool, side),
      share: poolShare(pool, side),
    })
    odds[slot.matchId] = {
      seasonCode: ctx.season.code,
      open: slot.state === 'open',
      teams: { [slot.teamAId]: line('a'), [slot.teamBId]: line('b') },
      points: pool.a + pool.b,
      players: pool.players,
    }
  }
  return odds
}

/** The odds shown on matches. They are an extra, so a page never fails for them. */
export async function loadMatchOdds(): Promise<Record<string, MatchOdds>> {
  try {
    return (await publicDataCache.wrap('prediction-odds', loadOdds)) as Record<string, MatchOdds>
  } catch (err) {
    console.error('Failed to load prediction odds:', err)
    return {}
  }
}
