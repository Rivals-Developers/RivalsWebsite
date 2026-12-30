/**
 * Picking the Grudge Match before it is on the site: the 5-8 Swiss team someone has going 0-2
 * against the team they have winning the LCQ. A side that is already decided shows the real team.
 *
 * Pure and client-safe, so the page and the server agree on who can be picked.
 */

import type { RollingSlot } from './rolling-pickems.ts'
import type { StageBracketData, StageSlot } from './seasons/stage-brackets.ts'

/** The Grudge Match's slot key, the same before and after its match is posted. */
export const GRUDGE_SLOT_KEY = 'grudge'

/** The 5-8 Swiss match between the two 0-1 teams; its loser is the 0-2 team. */
const LOW_MATCH_ID = 'swiss-5-8-r2-low'

type Side = { teamId: string | null; predicted: boolean }

function sideFrom(
  slot: StageSlot | undefined,
  picks: Record<string, string>,
  takes: 'winner' | 'loser'
): Side {
  const teams = [slot?.teamAId, slot?.teamBId]
  const pick = slot?.matchId ? picks[`m_${slot.matchId}`] : null
  const winner = slot?.winnerId ?? pick
  if (!winner || !teams.includes(winner)) return { teamId: null, predicted: false }
  const teamId = takes === 'winner' ? winner : (teams.find((id) => id !== winner) ?? null)
  return { teamId, predicted: !slot?.winnerId }
}

/** Who these picks put in the Grudge Match, or null once the real match is posted. */
export function grudgeSides(
  brackets: StageBracketData[],
  picks: Record<string, string>
): { swiss: Side; lcq: Side } | null {
  const rounds = (key: StageBracketData['key']) => brackets.find((b) => b.key === key)?.rounds
  const grudge = rounds('grudge')
  if (!grudge || grudge[0]?.slots[0]?.matchId) return null
  const low = rounds('swiss-5-8')?.[1]?.slots.find((s) => s.id === LOW_MATCH_ID)
  return {
    swiss: sideFrom(low, picks, 'loser'),
    lcq: sideFrom(rounds('lcq')?.at(-1)?.slots[0], picks, 'winner'),
  }
}

/** The Grudge Match to pick before it is posted. Null until both teams are known or predicted. */
export function predictedGrudgeSlot(
  brackets: StageBracketData[],
  picks: Record<string, string>
): RollingSlot | null {
  const sides = grudgeSides(brackets, picks)
  if (!sides?.swiss.teamId || !sides.lcq.teamId) return null
  return {
    key: GRUDGE_SLOT_KEY,
    kind: 'stage',
    groupKey: 'grudge',
    teamAId: sides.swiss.teamId,
    teamBId: sides.lcq.teamId,
    matchId: null,
    scheduledAt: null,
    startAt: null,
    state: 'open',
    winnerId: null,
    counts: true,
    week: null,
  }
}
