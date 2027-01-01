import { redirect } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { roleSyncOverview } from '#lib/server/discord-roles/sync.ts'

export const load = async ({ locals }: { locals: App.Locals }) => {
  if (!locals.user) {
    throw redirect(303, '/auth/login?returnTo=/admin/discord-roles')
  }
  await requireAdmin(locals.user)
  return { overview: await roleSyncOverview() }
}
