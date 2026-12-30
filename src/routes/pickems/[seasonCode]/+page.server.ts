import { error } from '@sveltejs/kit'

import { publicDataCache } from '#lib/server/cache.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import {
  getPickemContextsBySeasonCode,
  getPickemResults,
  getPickemSubmissionForProfile,
  getPickemTeamsByIds,
  listPickemPublicSubmissions,
  type PickemContext,
} from '#lib/server/pickems.ts'
import { loadPredictionDisplay, loadPredictionsOf } from '#lib/server/predictions.ts'
import {
  listRollingSubmissions,
  loadOwnTeamIds,
  loadRollingPicks,
} from '#lib/server/rolling-pickems.ts'
import { loadPickemStages } from '#lib/server/seasons/stage-brackets.ts'
import { getSeasonStandingsRanks } from '#lib/server/leaderboard/ranks.ts'
import {
  bracketSeedsWithOpponents,
  combinePickemSeasonTotals,
  isPickemComplete,
  isPickemLocked,
  rankPickemLeaderboardEntries,
  type PickemFormat,
} from '#lib/pickems.ts'
import { currentStage, stageSlots } from '#lib/seasons/stage-brackets.ts'
import type { PageServerLoad } from './$types'

type SharedDisplay = NonNullable<Awaited<ReturnType<typeof loadSharedDisplay>>>
type SharedPickemPage = Awaited<ReturnType<typeof loadSharedPage>>
type MySubmission = Awaited<ReturnType<typeof getPickemSubmissionForProfile>>

/** Everything one pick'em (the bracket or the weekly matchups) needs to render, without viewer data. */
async function loadSharedDisplay(context: PickemContext) {
  const { event, matches } = context
  if (!event) return null
  const preview = event.status === 'draft'

  // Results come from the real matches behind each slot — linked by an admin or
  // detected from the two teams that met. (The real bracket itself is drawn on
  // the leaderboard page.)
  const results = getPickemResults(event, matches)
  const [{ actualWinners, linkedResults }, submissions, standingsRanks] = await Promise.all([
    results,
    listPickemPublicSubmissions(
      event.id,
      matches,
      results.then((r) => r.actualWinners)
    ),
    event.format === 'bracket' ? getSeasonStandingsRanks(context.season.id).catch(() => ({})) : {},
  ])
  const leaderboard = rankPickemLeaderboardEntries(submissions)
  const locked = isPickemLocked(event)
  const complete = isPickemComplete(matches, actualWinners)

  // Weekly matchups can be defined by linking a real match instead of assigning
  // teams, so fill each slot's teams from its linked game when not set directly.
  // (Brackets keep their seed/propagation teams.)
  const resolvedMatches =
    event.format === 'matchups'
      ? matches.map((m) => {
          const link = linkedResults[m.slotKey]
          if (!link) return m
          return {
            ...m,
            teamAId: m.teamAId ?? link.teamAId ?? null,
            teamBId: m.teamBId ?? link.teamBId ?? null,
          }
        })
      : matches

  // Backfill any team a linked match or actual result references that the
  // seeds/assigned slots did not, so nothing renders as "Unknown team".
  const knownTeamIds = new Set(context.teams.map((t) => t.id))
  const referencedTeamIds = new Set<string>()
  for (const m of resolvedMatches) {
    for (const id of [m.teamAId, m.teamBId])
      if (id && !knownTeamIds.has(id)) referencedTeamIds.add(id)
  }
  for (const link of Object.values(linkedResults)) {
    for (const id of [link.teamAId, link.teamBId, link.winnerId])
      if (id && !knownTeamIds.has(id)) referencedTeamIds.add(id)
  }
  for (const id of Object.values(actualWinners))
    if (!knownTeamIds.has(id)) referencedTeamIds.add(id)
  const extraTeams =
    referencedTeamIds.size > 0 ? await getPickemTeamsByIds([...referencedTeamIds]) : []

  // Picked opponents have no stored seed; rank them 5–8 by regular season.
  const seeds =
    event.format === 'bracket'
      ? bracketSeedsWithOpponents(event, matches, standingsRanks)
      : (Object.fromEntries(event.seeds.map((s) => [s.teamId, s.seed])) as Record<string, number>)

  return {
    event,
    matches: resolvedMatches,
    teams: [...context.teams, ...extraTeams],
    seeds,
    resolvedSlotKeys: matches.filter((m) => m.actualWinnerId).map((m) => m.slotKey),
    submissions,
    leaderboard,
    actualWinners,
    complete,
    locked,
    preview,
  }
}

/** A rolling pick'em: matchups, pools and boards only. Other people's predictions load on request. */
async function loadSharedRolling(context: PickemContext) {
  const event = context.event!
  const game = loadPredictionDisplay(context)
  const [{ slots, pools, given, boards }, submissions] = await Promise.all([
    game,
    listRollingSubmissions(
      context,
      game.then((g) => g.slots)
    ),
  ])
  const teamIds = slots.flatMap((s) => [s.teamAId, s.teamBId])
  return {
    display: {
      event: { id: event.id, title: event.title, status: event.status },
      slots,
      teams: await getPickemTeamsByIds(teamIds),
      pools,
      given,
      boards,
      preview: event.status === 'draft',
    },
    submissions,
  }
}

async function loadSharedPage(seasonCode: string, includeDrafts: boolean) {
  // A season can run a playoff bracket and weekly matchups side by side.
  const { bracket: bracketCtx, matchups: matchupsCtx } =
    await getPickemContextsBySeasonCode(seasonCode)

  // A draft is hidden from the public; admins can open it as a read-only preview.
  const visible = (ctx: PickemContext) =>
    ctx.event && (ctx.event.status !== 'draft' || includeDrafts) ? ctx : null
  const contexts = { bracket: visible(bracketCtx), matchups: visible(matchupsCtx) }
  if (!contexts.bracket && !contexts.matchups) throw error(404, 'Pickem not available')

  const isRolling = Boolean(contexts.matchups?.event?.rolling)
  const [stages, playoffs, weekly, rolling] = await Promise.all([
    loadPickemStages(bracketCtx.season.id),
    contexts.bracket ? loadSharedDisplay(contexts.bracket) : null,
    contexts.matchups && !isRolling ? loadSharedDisplay(contexts.matchups) : null,
    contexts.matchups && isRolling ? loadSharedRolling(contexts.matchups) : null,
  ])

  // One season total across both pick'ems, counting only published ones.
  const published = [playoffs, weekly].filter((d) => d && !d.preview)
  const boards = published.map((d) => d!.submissions)
  const rollingPublished = rolling && !rolling.display.preview
  if (rollingPublished) boards.push(rolling.submissions)
  const seasonBoard = combinePickemSeasonTotals(boards)
  /*
   * The medal only means something once every result of every published
   * pick'em is in — before that the top is just whoever is ahead so far. A tie
   * at the top has no single champion, so nothing is awarded.
   */
  const seasonComplete =
    boards.length > 0 &&
    published.every((d) => d!.complete || d!.event.status === 'scored') &&
    // Matchups can go unplayed, so only an admin knows when these are over.
    (!rollingPublished || rolling.display.event.status === 'scored')
  const leaders = seasonBoard.filter((entry) => entry.rank === 1)
  const seasonChampionId =
    seasonComplete && leaders.length === 1 && leaders[0]!.score > 0 ? leaders[0]!.user.id : null

  return {
    season: bracketCtx.season,
    stages,
    playoffs,
    weekly,
    rolling: rolling?.display ?? null,
    seasonBoard,
    seasonChampionId,
  }
}

function attachViewer(
  display: SharedDisplay | null,
  mySubmission: MySubmission,
  isLoggedIn: boolean
) {
  if (!display) return null
  const locked = isPickemLocked(display.event)
  return {
    ...display,
    locked,
    mySubmission,
    viewer: {
      isLoggedIn,
      canEdit: isLoggedIn && display.event.status === 'open' && !locked,
    },
  }
}

// Guests and signed-in members share one cached copy of the published pick'ems;
// each member's own submission is read live so edits appear immediately.
export const load: PageServerLoad = async ({ locals, params, depends }) => {
  depends?.('app:viewer')
  const isAdmin = locals.user?.role === 'admin'
  const [shared, profileId] = await Promise.all([
    isAdmin
      ? loadSharedPage(params.seasonCode, true)
      : (publicDataCache.wrap(`pickem-shared:${params.seasonCode}`, () =>
          loadSharedPage(params.seasonCode, false)
        ) as Promise<SharedPickemPage>),
    getViewerProfileId(locals.user),
  ])

  const [myPlayoffs, myWeekly, myRolling, myPredictions, myTeamIds] = profileId
    ? await Promise.all([
        shared.playoffs ? getPickemSubmissionForProfile(shared.playoffs.event.id, profileId) : null,
        shared.weekly ? getPickemSubmissionForProfile(shared.weekly.event.id, profileId) : null,
        shared.rolling ? loadRollingPicks(shared.rolling.event.id, profileId) : null,
        shared.rolling ? loadPredictionsOf(shared.rolling.event.id, profileId) : [],
        shared.rolling ? loadOwnTeamIds(shared.season.id, profileId) : [],
      ])
    : [null, null, null, [], []]

  const isLoggedIn = Boolean(profileId)
  const playoffs = attachViewer(shared.playoffs, myPlayoffs, isLoggedIn)
  const weekly = attachViewer(shared.weekly, myWeekly, isLoggedIn)

  const rolling = shared.rolling && {
    ...shared.rolling,
    myPicks: myRolling ?? { picks: {}, pickedAt: {} },
    myPredictions,
    myTeamIds,
    viewer: { isLoggedIn, canEdit: isLoggedIn && shared.rolling.event.status === 'open' },
    now: Date.now(),
  }

  // Open the one still taking picks, else the bracket.
  const matchups = weekly ?? rolling
  const display: PickemFormat =
    matchups && (!playoffs || (matchups.viewer.canEdit && !playoffs.viewer.canEdit))
      ? 'matchups'
      : 'bracket'
  // Once stage matches are posted, the stage being played is where the picks are.
  const posted =
    (rolling &&
      shared.stages?.brackets.filter((b) => stageSlots(b).some((slot) => slot.matchId))) ||
    []
  const stage = currentStage(
    posted.map((b) => ({ key: b.key, slots: stageSlots(b) })),
    Date.now()
  )
  const defaultView = display === 'matchups' && stage ? stage : display

  return {
    season: shared.season,
    stages: shared.stages,
    playoffs,
    weekly,
    rolling,
    seasonBoard: shared.seasonBoard,
    seasonChampionId: shared.seasonChampionId,
    me: profileId ? { id: profileId } : null,
    defaultView,
  }
}
