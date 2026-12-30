import { error, json, type RequestHandler } from '@sveltejs/kit'

import { assertCanParticipate, requireProfile } from '#lib/server/auth/profile.ts'
import { clearPickemCaches } from '#lib/server/cache.ts'
import { savePrediction } from '#lib/server/predictions.ts'

/** Save one prediction: `{ slotKey, teamId, points }`, with a null team to take it back. */
export const POST: RequestHandler = async ({ locals, params, request }) => {
  const profile = await requireProfile(locals.user)
  assertCanParticipate(profile)

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const { slotKey, teamId, points } = body ?? {}
  if (typeof slotKey !== 'string' || (teamId !== null && typeof teamId !== 'string')) {
    throw error(400, 'Choose a match and a team')
  }
  const saved = await savePrediction({
    seasonId: params.seasonId!,
    profileId: profile.id,
    slotKey,
    teamId,
    points: typeof points === 'number' ? points : 0,
  })
  clearPickemCaches()
  return json(saved)
}
