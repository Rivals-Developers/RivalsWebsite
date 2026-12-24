import { requireNavPage } from '#lib/server/nav-visibility.ts'
import { loadSiteContent } from '#lib/server/content/site-content.ts'
import { DEFAULT_RULEBOOK_UPDATED } from '#lib/content/documents.ts'
import type { PageServerLoad } from './$types'

export const load: PageServerLoad = async ({ locals }) => {
  await requireNavPage(locals, 'rulebook')
  const { document, updatedAt } = await loadSiteContent('rulebook')
  // A scheduled launch counts as the latest update until the next save.
  const latest = [updatedAt, document.published ? document.publishAt : null]
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  return {
    rulebook: document,
    updatedOn: latest ? latest.slice(0, 10) : DEFAULT_RULEBOOK_UPDATED,
  }
}
