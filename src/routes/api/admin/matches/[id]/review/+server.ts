import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { settleReview } from '#lib/server/discord-bot/thread-match.ts'

/**
 * Approve what a player set from the match's Discord thread (the match, its
 * time, or both). It's already live, so this only clears the review flag; to
 * undo something, edit or delete the match as usual, or press Reject in the
 * thread.
 */
export const POST: RequestHandler = async ({ locals, params }) => {
  const admin = await requireAdmin(locals.user)
  if (!params.id) throw error(400, 'Missing match id')
  try {
    await settleReview(params.id, 'all', admin.id)
  } catch (err) {
    throw error(500, (err as Error).message)
  }
  return json({ success: true })
}
