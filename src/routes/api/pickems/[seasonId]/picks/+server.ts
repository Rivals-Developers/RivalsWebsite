import { error, json, type RequestHandler } from '@sveltejs/kit'

import { assertCanParticipate, requireProfile } from '#lib/server/auth/profile.ts'
import { clearPickemCaches } from '#lib/server/cache.ts'
import { saveRollingPick } from '#lib/server/rolling-pickems.ts'

/** Save or clear one pick of a rolling pick'em: `{ slotKey, teamId }`, with a null team to clear. */
export const POST: RequestHandler = async ({ locals, params, request }) => {
  const profile = await requireProfile(locals.user)
  assertCanParticipate(profile)

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const { slotKey, teamId } = body ?? {}
  if (typeof slotKey !== 'string' || (teamId !== null && typeof teamId !== 'string')) {
    throw error(400, 'Choose a match and a team')
  }
  const picks = await saveRollingPick({
    seasonId: params.seasonId!,
    profileId: profile.id,
    slotKey,
    teamId,
  })
  clearPickemCaches()
  return json(picks)
}
