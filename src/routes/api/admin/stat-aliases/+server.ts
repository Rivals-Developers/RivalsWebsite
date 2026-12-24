import { error, json, type RequestHandler } from '@sveltejs/kit'

import { requireAdmin } from '#lib/server/auth/profile.ts'
import {
  StatAliasError,
  linkStatAlias,
  rejectStatAlias,
  undoStatAliasDecision,
  type AliasActionResult,
} from '#lib/server/players/stat-aliases.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { syncRatingsList } from '#lib/server/discord/ratings.ts'

/**
 * Decisions on past-season stat aliases (see `#lib/server/players/stat-aliases`).
 * `action` is `link` (credit every unlinked row under `base` to `profileId`),
 * `reject` (stop suggesting that pair) or `undo` (reverse decision `actionId`).
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => ({}))
  const action = typeof body.action === 'string' ? body.action : ''
  const base = typeof body.base === 'string' ? body.base : ''
  const profileId = typeof body.profileId === 'string' ? body.profileId.trim() : ''

  try {
    let result: AliasActionResult | null = null
    if (action === 'link') {
      if (!profileId) throw error(400, 'A player is required.')
      result = await linkStatAlias({ base, profileId, adminProfileId: admin.id })
    } else if (action === 'reject') {
      await rejectStatAlias({ base, profileId, adminProfileId: admin.id })
    } else if (action === 'undo') {
      const actionId = Number(body.actionId)
      if (!Number.isInteger(actionId)) throw error(400, 'A decision id is required.')
      result = await undoStatAliasDecision({ actionId, adminProfileId: admin.id })
    } else {
      throw error(400, 'action must be link, reject or undo')
    }

    if (result?.approvedChanged) inBackground('ratings list', syncRatingsList)
    return json({ success: true, result })
  } catch (err) {
    if (err instanceof StatAliasError) throw error(err.status, err.message)
    throw err
  }
}
