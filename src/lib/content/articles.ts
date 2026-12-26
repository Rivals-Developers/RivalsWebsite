/**
 * Articles written on the site by writers (and admins). Shapes and the input
 * normalizer shared by the editor and the server, so both agree on limits.
 *
 * Bodies use the same light formatting as the rulebook and FAQ; see format.ts.
 */

import { slugify } from './format'

export const ARTICLE_LIMITS = {
  title: 200,
  summary: 400,
  body: 60_000,
  slug: 80,
} as const

export type ArticleStatus = 'draft' | 'published'

/** What lists, cards and the sidebar show. */
export type ArticleSummary = {
  id: string
  slug: string
  title: string
  summary: string
  coverUrl: string | null
  /** A small still copy of the cover, for lists. */
  coverThumbUrl: string | null
  pinned: boolean
  status: ArticleStatus
  publishedAt: string | null
  updatedAt: string
  author: { id: string; name: string } | null
}

export type Article = ArticleSummary & {
  body: string
  coverImagePath: string | null
  createdAt: string
}

/** The fields the editor sends. Status and pinning travel separately. */
export type ArticleInput = {
  title: string
  slug: string
  summary: string
  body: string
  coverImagePath: string | null
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').slice(0, max) : ''
}

/** Object paths in the article-media bucket look like `<folder>/<uuid>-<name>`. */
const MEDIA_PATH = /^[a-z0-9-]+\/[a-z0-9-]+-[\w.-]+$/i

export function isArticleMediaPath(path: string): boolean {
  return MEDIA_PATH.test(path)
}

export function normalizeArticleInput(raw: unknown): ArticleInput {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const title = text(r.title, ARTICLE_LIMITS.title).trim()
  const cover = text(r.coverImagePath, 300).trim()
  return {
    title,
    // Blank means "from the title"; anything typed is cleaned the same way.
    slug: articleSlug(text(r.slug, ARTICLE_LIMITS.slug * 2) || title),
    summary: text(r.summary, ARTICLE_LIMITS.summary).trim(),
    body: text(r.body, ARTICLE_LIMITS.body),
    coverImagePath: isArticleMediaPath(cover) ? cover : null,
  }
}

export function articleSlug(value: string): string {
  return slugify(value, ARTICLE_LIMITS.slug)
}

/** Problems that block a save. */
export function validateArticleInput(input: ArticleInput): string[] {
  const problems: string[] = []
  if (!input.title) problems.push('Give the article a title.')
  else if (!input.slug) problems.push('The link needs at least one letter or number.')
  return problems
}

/** Roughly how long the body takes to read, for the byline. */
export function readingMinutes(body: string): number {
  const words = body.split(/\s+/).filter(Boolean).length
  return Math.max(1, Math.round(words / 220))
}
