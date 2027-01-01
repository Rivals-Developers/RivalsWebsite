import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { approveRemovals, setRoleSyncEnabled } from '#lib/server/discord-roles/sync.ts'
import type { RolePair } from '#lib/server/discord-roles/plan.ts'

const isPair = (p: unknown): p is RolePair =>
  typeof (p as RolePair | null)?.discordId === 'string' &&
  typeof (p as RolePair | null)?.roleId === 'string'

/**
 * The Discord team role sync (see `#lib/server/discord-roles/sync`). `action` is
 * `enable`, `disable`, or `approve-removals` with the held `removals` the admin saw.
 * The minute sync makes the changes in Discord.
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => null)
  const action = body?.action

  if (action === 'enable' || action === 'disable') {
    await setRoleSyncEnabled(action === 'enable', admin.id)
    await logAdminAction({
      adminProfileId: admin.id,
      actionType: `discord_role_sync_${action}d`,
      targetTable: 'discord_role_sync',
    })
    return json({ success: true })
  }
  if (action === 'approve-removals') {
    const removals: unknown = body.removals
    if (!Array.isArray(removals) || removals.length === 0 || !removals.every(isPair))
      throw error(400, 'Missing removals')
    const approved = await approveRemovals(removals)
    await logAdminAction({
      adminProfileId: admin.id,
      actionType: 'discord_role_removals_approved',
      targetTable: 'discord_team_roles',
      details: { approved },
    })
    return json({ success: true, approved })
  }
  throw error(400, 'action must be enable, disable or approve-removals')
}
