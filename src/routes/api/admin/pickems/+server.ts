import { json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { loadPickemTab } from '#lib/server/admin/dashboard.ts'

export const GET: RequestHandler = async ({ locals }) => {
  await requireAdmin(locals.user)
  return json(await loadPickemTab())
}
