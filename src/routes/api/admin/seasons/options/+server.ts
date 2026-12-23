import { json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '$lib/server/auth/profile'
import { loadSeasonTabOptions } from '$lib/server/admin/dashboard'

export const GET: RequestHandler = async ({ locals }) => {
  await requireAdmin(locals.user)
  return json(await loadSeasonTabOptions())
}
