import { error } from '@sveltejs/kit'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { TtlCache } from '#lib/server/cache.ts'
import { clearEdgeTags } from '#lib/server/edge-cache.ts'
import { fetchAllRowsResult } from '#lib/server/supabase/fetch-all.ts'
import {
  normalizeArticleInput,
  validateArticleInput,
  type Article,
  type ArticleStatus,
  type ArticleSummary,
} from '#lib/content/articles.ts'

export const ARTICLE_MEDIA_BUCKET = 'article-media'

const SUMMARY_COLUMNS = `
  id, slug, title, summary, cover_image_path, pinned, status, published_at, updated_at,
  author:profiles!articles_author_profile_id_fkey (id, display_name)
`
const FULL_COLUMNS = `${SUMMARY_COLUMNS}, body, created_at`

type AuthorRef = { id: string; display_name: string | null }

type ArticleRow = {
  id: string
  slug: string
  title: string
  summary: string
  cover_image_path: string | null
  pinned: boolean
  status: ArticleStatus
  published_at: string | null
  updated_at: string
  author: AuthorRef | AuthorRef[] | null
  body?: string
  created_at?: string
}

export function articleMediaUrl(path: string | null): string | null {
  if (!path) return null
  return supabaseAdmin.storage.from(ARTICLE_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl
}

function toSummary(row: ArticleRow): ArticleSummary {
  const author = Array.isArray(row.author) ? row.author[0] : row.author
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    coverUrl: articleMediaUrl(row.cover_image_path),
    coverThumbUrl: row.cover_image_path ? `/og/article-thumb/${row.cover_image_path}` : null,
    pinned: row.pinned,
    status: row.status,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
    // Never fall back to an email address: bylines are public.
    author: author ? { id: author.id, name: author.display_name ?? 'Rivals' } : null,
  }
}

function toArticle(row: ArticleRow): Article {
  return {
    ...toSummary(row),
    body: row.body ?? '',
    coverImagePath: row.cover_image_path,
    createdAt: row.created_at ?? row.updated_at,
  }
}

// ── Public reads ────────────────────────────────────────────────────────────

const publishedCache = new TtlCache<ArticleSummary[]>({ ttlMs: 30_000, maxEntries: 8 })

/** Published articles, pinned first, then newest. Cached briefly: the home page and nav read it. */
export async function loadPublishedArticles(limit = 50): Promise<ArticleSummary[]> {
  return publishedCache.wrap(`published:${limit}`, async () => {
    const { data, error: readError } = await supabaseAdmin
      .from('articles')
      .select(SUMMARY_COLUMNS)
      .eq('status', 'published')
      .order('pinned', { ascending: false })
      .order('published_at', { ascending: false })
      .limit(limit)
    if (readError) {
      // The table may not exist yet if migrations have not been applied.
      console.error('[articles] failed to load published list', readError.message)
      return []
    }
    return ((data ?? []) as ArticleRow[]).map(toSummary)
  })
}

/** Whether the Articles tab belongs in the header. */
export async function hasPublishedArticles(): Promise<boolean> {
  return (await loadPublishedArticles(1)).length > 0
}

export function invalidateArticleCaches(): void {
  publishedCache.clear()
  clearEdgeTags('articles')
}

export async function loadArticleBySlug(slug: string): Promise<Article | null> {
  const { data, error: readError } = await supabaseAdmin
    .from('articles')
    .select(FULL_COLUMNS)
    .eq('slug', slug)
    .maybeSingle()
  if (readError) console.error('[articles] failed to load by slug', readError.message)
  return data ? toArticle(data as ArticleRow) : null
}

export async function loadArticleById(id: string): Promise<Article | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data, error: readError } = await supabaseAdmin
    .from('articles')
    .select(FULL_COLUMNS)
    .eq('id', id)
    .maybeSingle()
  if (readError) console.error('[articles] failed to load by id', readError.message)
  return data ? toArticle(data as ArticleRow) : null
}

// ── Writing ─────────────────────────────────────────────────────────────────

export type ArticleEditor = { id: string; role: string | null }

export function canEditArticle(
  editor: ArticleEditor,
  article: Pick<ArticleSummary, 'author'>
): boolean {
  return editor.role === 'admin' || article.author?.id === editor.id
}

/** Everything a writer can open in /write: their own, or all of them for an admin. */
export async function loadEditableArticles(editor: ArticleEditor): Promise<ArticleSummary[]> {
  let query = supabaseAdmin
    .from('articles')
    .select(SUMMARY_COLUMNS)
    .order('updated_at', { ascending: false })
    .limit(200)
  if (editor.role !== 'admin') query = query.eq('author_profile_id', editor.id)
  const { data, error: readError } = await query
  if (readError) {
    console.error('[articles] failed to load editable list', readError.message)
    return []
  }
  return ((data ?? []) as ArticleRow[]).map(toSummary)
}

/** Everyone an admin can credit an article to, by name. Unnamed profiles are left out. */
export async function loadArticleAuthorOptions(): Promise<{ id: string; name: string }[]> {
  const { data, error: readError } = await fetchAllRowsResult<AuthorRef>(() =>
    supabaseAdmin
      .from('profiles')
      .select('id, display_name')
      .not('display_name', 'is', null)
      .order('display_name')
      .order('id')
  )
  if (readError) console.error('[articles] failed to load author options', readError.message)
  return data.flatMap((p) => (p.display_name?.trim() ? [{ id: p.id, name: p.display_name }] : []))
}

async function assertAuthorExists(profileId: string): Promise<void> {
  const { data, error: readError } = /^[0-9a-f-]{36}$/i.test(profileId)
    ? await supabaseAdmin.from('profiles').select('id').eq('id', profileId).maybeSingle()
    : { data: null, error: null }
  if (readError) {
    console.error('[articles] failed to check author', readError.message)
    throw error(500, 'Failed to save the article')
  }
  if (!data) throw error(400, 'That author no longer exists. Choose someone else.')
}

export class ArticleConflictError extends Error {}

const CONFLICT_MESSAGE =
  'This article was saved somewhere else while you were editing. Reload to see those changes.'

/** `base`, or `base-2`, `base-3`… whichever no other article uses. */
async function uniqueSlug(base: string, ownId: string | null): Promise<string> {
  const { data } = await supabaseAdmin.from('articles').select('id, slug').like('slug', `${base}%`)
  const taken = new Set(
    ((data ?? []) as { id: string; slug: string }[])
      .filter((r) => r.id !== ownId)
      .map((r) => r.slug)
  )
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`.slice(0, 80)
  return slug
}

export type SaveArticleOptions = {
  /** Publish, unpublish, or leave the status alone. */
  status?: ArticleStatus
  /** Admins only; ignored for writers. */
  pinned?: boolean
  /** Who the byline credits. Admins only; ignored for writers. */
  authorProfileId?: string
  /** The version the editor opened; null when creating. */
  expectedUpdatedAt: string | null
}

/**
 * Creates (id null) or updates an article. A writer may only touch their own;
 * an admin may touch any. Refuses to overwrite a save made since the editor
 * opened, the same way the rulebook editor does.
 */
export async function saveArticle(
  editor: ArticleEditor,
  id: string | null,
  raw: unknown,
  options: SaveArticleOptions
): Promise<Article> {
  const input = normalizeArticleInput(raw)
  const problems = validateArticleInput(input)
  if (problems.length > 0) throw error(400, problems[0])

  const existing = id ? await loadArticleById(id) : null
  if (id && !existing) throw error(404, 'Article not found')
  if (existing && !canEditArticle(editor, existing)) {
    throw error(403, 'You can only edit your own articles')
  }
  if (existing && existing.updatedAt !== options.expectedUpdatedAt) {
    throw new ArticleConflictError(CONFLICT_MESSAGE)
  }

  const status = options.status ?? existing?.status ?? 'draft'
  const row: Record<string, unknown> = {
    title: input.title,
    slug: await uniqueSlug(input.slug, id),
    summary: input.summary,
    body: input.body,
    cover_image_path: input.coverImagePath,
    status,
  }
  // The first publish stamps the date; unpublishing and republishing keeps it.
  if (status === 'published' && !existing?.publishedAt) row.published_at = new Date().toISOString()
  if (editor.role === 'admin' && typeof options.pinned === 'boolean') row.pinned = options.pinned
  if (!existing) row.author_profile_id = editor.id
  if (
    editor.role === 'admin' &&
    options.authorProfileId &&
    options.authorProfileId !== (existing ? existing.author?.id : editor.id)
  ) {
    await assertAuthorExists(options.authorProfileId)
    row.author_profile_id = options.authorProfileId
  }

  const write = existing
    ? supabaseAdmin
        .from('articles')
        .update(row)
        .eq('id', existing.id)
        // Guards the race between the check above and this write.
        .eq('updated_at', existing.updatedAt)
    : supabaseAdmin.from('articles').insert(row)

  const { data, error: writeError } = await write.select(FULL_COLUMNS).maybeSingle()
  if (writeError) {
    if (writeError.code === '23505') throw error(409, 'Another article already uses that link name')
    console.error('[articles] save failed', writeError.message)
    throw error(500, 'Failed to save the article')
  }
  if (!data) throw new ArticleConflictError(CONFLICT_MESSAGE)

  const saved = toArticle(data as ArticleRow)
  // Draft-only edits never change public pages; only invalidate when published state is involved.
  if (existing?.status === 'published' || saved.status === 'published') invalidateArticleCaches()
  await removeOrphanedCover(existing?.coverImagePath ?? null, input.coverImagePath)
  return saved
}

export async function deleteArticle(editor: ArticleEditor, id: string): Promise<void> {
  const existing = await loadArticleById(id)
  if (!existing) throw error(404, 'Article not found')
  if (!canEditArticle(editor, existing)) throw error(403, 'You can only delete your own articles')

  const { error: deleteError } = await supabaseAdmin.from('articles').delete().eq('id', id)
  if (deleteError) {
    console.error('[articles] delete failed', deleteError.message)
    throw error(500, 'Failed to delete the article')
  }

  // Its discussion goes with it, so the sidebar never links to a dead page.
  await supabaseAdmin.from('comments').delete().eq('entity_type', 'article').eq('entity_id', id)
  if (existing.status === 'published') invalidateArticleCaches()
  await removeOrphanedCover(existing.coverImagePath, null)
}

/**
 * A replaced cover is deleted. Images inside bodies are not: the same URL may
 * have been pasted into another article, and they are small.
 */
async function removeOrphanedCover(previous: string | null, next: string | null) {
  if (!previous || previous === next) return
  const { error: removeError } = await supabaseAdmin.storage
    .from(ARTICLE_MEDIA_BUCKET)
    .remove([previous])
  if (removeError) console.warn('[articles] could not remove old cover', removeError.message)
}
