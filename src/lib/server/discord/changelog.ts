import type {
  FaqDocument,
  RulebookDocument,
  SiteContentDocuments,
  SiteContentKey,
} from '#lib/content/documents.ts'
import type { WebhookPayload } from './webhook'

/*
 * #rivals-changelog: what changed in the published rulebook or FAQ.
 *
 * Only what the public can see is compared (hidden drafts are invisible on
 * both sides), so editing a draft posts nothing and un-hiding a section posts
 * it as added. Items are matched by their stable key, so reordering alone is
 * not a change. Nothing posts until a document is published: the first
 * publish is the launch, not a changelog entry.
 */

export type ChangeKind = 'Added' | 'Changed' | 'Renamed' | 'Removed'

export type ContentChange = {
  kind: ChangeKind
  /** "6.2.1" for the rulebook; the category for the FAQ. */
  label: string
  title: string
  /** The new text, for added and changed items. */
  body: string
  /** The old title, for renamed items. */
  previousTitle?: string
}

type Item = { key: string; label: string; title: string; body: string }

function rulebookItems(doc: RulebookDocument): Item[] {
  const items: Item[] = []
  doc.sections
    .filter((s) => !s.hidden)
    .forEach((section, i) => {
      items.push({ key: section.key, label: `${i + 1}`, title: section.title, body: section.body })
      section.subsections
        .filter((sub) => !sub.hidden)
        .forEach((sub, j) => {
          const label = `${i + 1}.${j + 1}`
          items.push({ key: sub.key, label, title: sub.title, body: sub.body })
          sub.subsections
            .filter((clause) => !clause.hidden)
            .forEach((clause, k) => {
              items.push({
                key: clause.key,
                label: `${label}.${k + 1}`,
                title: clause.title,
                body: clause.body,
              })
            })
        })
    })
  return items
}

function faqItems(doc: FaqDocument): Item[] {
  return doc.categories
    .filter((c) => !c.hidden)
    .flatMap((category) =>
      category.entries
        .filter((e) => !e.hidden)
        .map((e) => ({ key: e.key, label: category.title, title: e.question, body: e.answer }))
    )
}

const same = (a: string, b: string) => a.trim() === b.trim()

function diffItems(before: Item[], after: Item[]): ContentChange[] {
  const old = new Map(before.map((item) => [item.key, item]))
  const kept = new Set(after.map((item) => item.key))
  const changes: ContentChange[] = []

  for (const item of after) {
    const prev = old.get(item.key)
    if (!prev) {
      changes.push({ kind: 'Added', label: item.label, title: item.title, body: item.body })
    } else if (!same(prev.body, item.body)) {
      changes.push({ kind: 'Changed', label: item.label, title: item.title, body: item.body })
    } else if (!same(prev.title, item.title)) {
      changes.push({
        kind: 'Renamed',
        label: item.label,
        title: item.title,
        body: '',
        previousTitle: prev.title,
      })
    }
  }
  for (const item of before) {
    if (!kept.has(item.key)) {
      changes.push({ kind: 'Removed', label: item.label, title: item.title, body: '' })
    }
  }
  return changes
}

/** Public changes between two saved versions; empty unless both are published. */
export function diffSiteContent<K extends SiteContentKey>(
  key: K,
  before: SiteContentDocuments[K] | null,
  after: SiteContentDocuments[K]
): ContentChange[] {
  if (!before?.published || !after.published) return []
  return key === 'rulebook'
    ? diffItems(rulebookItems(before as RulebookDocument), rulebookItems(after as RulebookDocument))
    : diffItems(faqItems(before as FaqDocument), faqItems(after as FaqDocument))
}

const MESSAGE_LIMIT = 2000
const BODY_LIMIT = 1500

function changeBlock(change: ContentChange, separator: string): string {
  const heading = `**${change.label}${separator}${change.title} ${change.kind}**`
  const lines = [heading]
  if (change.previousTitle) lines.push(`Previously: ${change.previousTitle}`)
  const body = change.body.trim()
  if (body) {
    lines.push(body.length > BODY_LIMIT ? `${body.slice(0, BODY_LIMIT).trimEnd()}…` : body)
  }
  return lines.join('\n')
}

const DOC_NAMES: Record<SiteContentKey, string> = { rulebook: 'Rulebook', faq: 'FAQ' }
const DOC_PATHS: Record<SiteContentKey, string> = { rulebook: '/rulebook', faq: '/faq' }

/**
 * One or more messages (Discord caps each at 2000 characters). Each change is
 * a bold "number  title  kind" line followed by the new text; the link to the
 * page closes the last message.
 */
export function changelogPayloads(
  key: SiteContentKey,
  changes: ContentChange[],
  site: string
): WebhookPayload[] {
  if (changes.length === 0) return []
  // Rulebook numbers line up like "6.2.1    Title"; FAQ categories read "Category — Question".
  const separator = key === 'rulebook' ? '    ' : ' — '
  const blocks = changes.map((change) => changeBlock(change, separator))
  blocks.push(`Full ${DOC_NAMES[key]}: <${site}${DOC_PATHS[key]}>`)

  const messages: string[] = []
  let current = `## ${DOC_NAMES[key]} Update`
  for (const block of blocks) {
    if (current.length + 2 + block.length > MESSAGE_LIMIT) {
      messages.push(current)
      current = block
    } else {
      current = `${current}\n\n${block}`
    }
  }
  messages.push(current)
  return messages.map((content) => ({ content }))
}
