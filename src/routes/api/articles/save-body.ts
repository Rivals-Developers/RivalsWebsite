import type { ArticleStatus } from '#lib/content/articles.ts'

/** The shared shape of create and update requests. */
export function parseSaveBody(body: Record<string, unknown>) {
  const status: ArticleStatus | undefined =
    body.status === 'published' || body.status === 'draft' ? body.status : undefined
  return {
    article: body.article,
    status,
    pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
    authorProfileId: typeof body.authorProfileId === 'string' ? body.authorProfileId : undefined,
    expectedUpdatedAt: typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : null,
  }
}
