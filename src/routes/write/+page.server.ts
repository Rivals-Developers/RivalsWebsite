import { redirect } from '@sveltejs/kit'
import { requireWriter } from '#lib/server/auth/profile.ts'
import { loadEditableArticles } from '#lib/server/articles/index.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) throw redirect(303, '/auth/login?returnTo=/write')
  const writer = await requireWriter(locals.user)
  return {
    articles: await loadEditableArticles(writer),
    isAdmin: writer.role === 'admin',
  }
}
