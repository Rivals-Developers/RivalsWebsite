/**
 * Light formatting for admin-written content bodies. Parsed into a tree the
 * page renders with ordinary elements, never `{@html}`, so admin text cannot
 * inject markup.
 *
 * Block syntax (one per line):
 *   blank line   -> new paragraph
 *   ## Heading   -> large heading
 *   ### Heading  -> small heading
 *   - item       -> bulleted list
 *   1. item      -> numbered list
 *   > text       -> highlighted note
 *   | a | b |    -> table row; a following |---|---| row makes the first row
 *                   the header, and | == Title | is a full-width group row;
 *                   |===|===| instead of |---|---| puts each group in its own
 *                   small table, side by side where there is room
 *   ![caption](https://…/image.png) -> image, caption optional
 *   a YouTube / Twitch / Streamable link alone on a line -> embedded clip
 *   ---          -> divider
 *
 * Inline syntax: **bold**, *italic*, [link text](https://..., /path or #anchor),
 * {green: coloured text} from a fixed palette (CONTENT_COLORS), and a bare
 * https:// address becomes a link.
 */

import { parseClipUrl } from '$lib/media/clip-embed'

export type InlineSegment =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'link'; text: string; href: string; external: boolean }
  | { type: 'color'; color: ContentColor; text: string; inline: InlineSegment[] }

/**
 * Colours an author can name. A fixed list mapped to theme colours, never a raw
 * CSS value, so text stays readable on the site's background.
 */
export const CONTENT_COLOR_VALUES = {
  red: 'var(--bad-text)',
  orange: '#fdba74',
  yellow: 'var(--gold-text)',
  green: 'var(--good-text)',
  teal: 'var(--teal-text)',
  blue: 'var(--info)',
  purple: 'var(--accent-text)',
  pink: 'var(--magenta)',
  gray: 'var(--text-muted)',
} as const
export type ContentColor = keyof typeof CONTENT_COLOR_VALUES
export const CONTENT_COLORS = Object.keys(CONTENT_COLOR_VALUES) as ContentColor[]

/** `## Heading` is 2, `### Heading` (or deeper) is 3. */
export type HeadingLevel = 2 | 3

export type ContentBlock =
  | { type: 'p'; lines: InlineSegment[][] }
  | { type: 'h'; level: HeadingLevel; inline: InlineSegment[] }
  | { type: 'note'; lines: InlineSegment[][] }
  | { type: 'ul' | 'ol'; items: InlineSegment[][] }
  | {
      type: 'table'
      columns: number
      head: InlineSegment[][] | null
      rows: TableRow[]
      /** Each group is shown as its own small table, side by side (`|===|===|`). */
      split: boolean
    }
  | { type: 'image'; src: string; caption: InlineSegment[]; alt: string }
  | { type: 'clip'; url: string }
  | { type: 'divider' }

/** A body row (every cell padded to the table's column count) or a full-width group label. */
export type TableRow =
  | { type: 'cells'; cells: InlineSegment[][] }
  | { type: 'group'; inline: InlineSegment[] }

export const FORMAT_HELP = [
  ['## Heading', 'large heading'],
  ['### Heading', 'small heading'],
  ['- item', 'bullet list'],
  ['1. item', 'numbered list'],
  ['> text', 'highlighted note'],
  ['| Week | Dates |', 'table row'],
  ['|---|---|', 'under the first row: makes it the header'],
  ['| == Playoffs |', 'full-width group row in a table'],
  ['|===|===|', 'in place of |---|---|: each group becomes its own table, side by side'],
  ['**bold** / *italic*', 'emphasis'],
  ['{green: text}', `coloured text: ${CONTENT_COLORS.join(', ')}`],
  ['[text](https://…)', 'link'],
  ['[text](#map-veto)', 'link to a rulebook section or ### heading (🔗 on the page copies it)'],
  ['https://…', 'a bare address becomes a link'],
  ['![caption](https://…/pic.png)', 'image on its own line (caption optional)'],
  ['https://youtu.be/…', 'YouTube, Twitch or Streamable link alone on a line: embedded clip'],
  ['---', 'divider'],
  ['blank line', 'new paragraph'],
] as const

const COLOR_NAMES = CONTENT_COLORS.join('|')
const INLINE = new RegExp(
  String.raw`\*\*(.+?)\*\*|\*(.+?)\*|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+)` +
    String.raw`|\{(${COLOR_NAMES})\s*:\s*([^{}]*?)\s*\}`,
  'gi'
)

/** Trailing punctuation that ends a sentence rather than a bare URL. */
const URL_TRAILING = /[.,;:!?'"]+$/

/** URL-safe slug: `4.2 Map Veto!` -> `4-2-map-veto`. */
export function slugify(value: string, max = 80): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')
}

const inlineText = (segments: InlineSegment[]) => segments.map((s) => s.text).join('')

/**
 * Ids for a body's `### headings`, in order, made from their text. Each id is
 * added to `used`, so a page can pass one set through every body (seeded with
 * its own anchors) and no two targets ever share an id.
 */
export function claimHeadingIds(body: string, used: Set<string>): string[] {
  return parseContent(body)
    .filter((block) => block.type === 'h')
    .map((block) => {
      const base = slugify(inlineText(block.inline)) || 'heading'
      let id = base
      for (let n = 2; used.has(id); n++) id = `${base}-${n}`
      used.add(id)
      return id
    })
}

/**
 * Heading ids for every body on a page, keyed like `bodies`, never reusing one
 * of `reserved` (the page's own anchors) or each other.
 */
export function claimPageHeadingIds(
  bodies: [key: string, body: string][],
  reserved: string[]
): Map<string, string[]> {
  const used = new Set(reserved)
  return new Map(bodies.map(([key, body]) => [key, claimHeadingIds(body, used)]))
}

function safeHref(href: string): string | null {
  return /^(https?:\/\/|mailto:|\/|#)/i.test(href) ? href : null
}

/** Image sources: https anywhere, or a path on this site. Never data: or javascript:. */
function safeImageSrc(src: string): string | null {
  return /^(https:\/\/|\/(?!\/))/i.test(src) ? src : null
}

const IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/
const BARE_URL_LINE = /^https?:\/\/\S+$/
const DIVIDER = /^(-{3,}|\*{3,}|_{3,})$/

export function parseInline(source: string): InlineSegment[] {
  const out: InlineSegment[] = []
  let last = 0
  for (const match of source.matchAll(INLINE)) {
    const index = match.index ?? 0
    if (index > last) out.push({ type: 'text', text: source.slice(last, index) })
    if (match[6] !== undefined) {
      // Colour wraps other inline formatting: {green: **Signed**}.
      const inline = parseInline(match[7])
      out.push({
        type: 'color',
        color: match[6].toLowerCase() as ContentColor,
        text: inlineText(inline),
        inline,
      })
    } else if (match[1] !== undefined) out.push({ type: 'bold', text: match[1] })
    else if (match[2] !== undefined) out.push({ type: 'italic', text: match[2] })
    else if (match[5] !== undefined) {
      // A bare address: leave trailing sentence punctuation outside the link.
      const href = match[5].replace(URL_TRAILING, '')
      out.push({ type: 'link', text: href, href, external: true })
      last = index + href.length
      continue
    } else {
      const href = safeHref(match[4])
      out.push(
        href
          ? { type: 'link', text: match[3], href, external: /^https?:/i.test(href) }
          : { type: 'text', text: match[0] }
      )
    }
    last = index + match[0].length
  }
  if (last < source.length) out.push({ type: 'text', text: source.slice(last) })
  return out
}

/** Cells of a `| a | b |` line; `\|` keeps a literal pipe inside a cell. */
function splitCells(line: string): string[] {
  const inner = line.replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim())
}

const TABLE_SEPARATOR = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/
/** `|===|===|`: like the header separator, and splits the table by group. */
const TABLE_SPLIT_SEPARATOR = /^\|?\s*={3,}\s*(\|\s*={3,}\s*)*\|?$/
const TABLE_GROUP = /^\|\s*==\s*(.*?)\s*\|?$/

type TableDraft = {
  type: 'table-draft'
  head: string[] | null
  split: boolean
  rows: ({ type: 'cells'; cells: string[] } | { type: 'group'; text: string })[]
}

function finishTable(draft: TableDraft): ContentBlock {
  const columns = Math.max(
    1,
    draft.head?.length ?? 0,
    ...draft.rows.map((r) => (r.type === 'cells' ? r.cells.length : 0))
  )
  const pad = (cells: string[]) =>
    Array.from({ length: columns }, (_, i) => parseInline(cells[i] ?? ''))
  return {
    type: 'table',
    columns,
    head: draft.head ? pad(draft.head) : null,
    split: draft.split,
    rows: draft.rows.map((r) =>
      r.type === 'group'
        ? { type: 'group', inline: parseInline(r.text) }
        : { type: 'cells', cells: pad(r.cells) }
    ),
  }
}

export function parseContent(body: string): ContentBlock[] {
  const blocks: ContentBlock[] = []
  // Held in an object so TypeScript does not narrow it across flush() calls.
  const open: { block: ContentBlock | TableDraft | null } = { block: null }

  const flush = () => {
    if (open.block)
      blocks.push(open.block.type === 'table-draft' ? finishTable(open.block) : open.block)
    open.block = null
  }

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      flush()
      continue
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    const bullet = /^[-*•]\s+(.*)$/.exec(line)
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line)
    const note = /^>\s?(.*)$/.exec(line)
    const current = open.block

    if (line.startsWith('|')) {
      const table: TableDraft =
        current?.type === 'table-draft'
          ? current
          : { type: 'table-draft', head: null, split: false, rows: [] }
      if (table !== current) {
        flush()
        open.block = table
      }
      const group = TABLE_GROUP.exec(line)
      const splitSeparator = TABLE_SPLIT_SEPARATOR.test(line)
      if (splitSeparator) table.split = true
      if (splitSeparator || TABLE_SEPARATOR.test(line)) {
        // Only right under the first row does a separator mean "that row is the header".
        const first = table.rows[0]
        if (!table.head && table.rows.length === 1 && first.type === 'cells') {
          table.head = first.cells
          table.rows = []
        }
      } else if (group) {
        table.rows.push({ type: 'group', text: group[1] })
      } else {
        table.rows.push({ type: 'cells', cells: splitCells(line) })
      }
      continue
    }

    if (current?.type === 'table-draft') flush()
    const block = open.block as ContentBlock | null

    const image = IMAGE_LINE.exec(line)
    const imageSrc = image ? safeImageSrc(image[2]) : null
    const clip = BARE_URL_LINE.test(line) && parseClipUrl(line) ? line : null

    if (heading) {
      flush()
      blocks.push({
        type: 'h',
        level: heading[1].length <= 2 ? 2 : 3,
        inline: parseInline(heading[2]),
      })
    } else if (image && imageSrc) {
      flush()
      blocks.push({
        type: 'image',
        src: imageSrc,
        caption: parseInline(image[1]),
        alt: inlineText(parseInline(image[1])),
      })
    } else if (clip) {
      flush()
      blocks.push({ type: 'clip', url: clip })
    } else if (DIVIDER.test(line)) {
      flush()
      blocks.push({ type: 'divider' })
    } else if (bullet || numbered) {
      const type = bullet ? 'ul' : 'ol'
      const item = parseInline((bullet ?? numbered)![1])
      if ((block?.type === 'ul' || block?.type === 'ol') && block.type === type) {
        block.items.push(item)
      } else {
        flush()
        open.block = { type, items: [item] }
      }
    } else if (note) {
      if (block?.type === 'note') block.lines.push(parseInline(note[1]))
      else {
        flush()
        open.block = { type: 'note', lines: [parseInline(note[1])] }
      }
    } else if (block?.type === 'p') {
      block.lines.push(parseInline(line))
    } else {
      flush()
      open.block = { type: 'p', lines: [parseInline(line)] }
    }
  }
  flush()
  return blocks
}

export type TableCard = {
  title: InlineSegment[] | null
  rows: InlineSegment[][][]
}

/**
 * A split table's rows as one small table per group. Rows before the first
 * group row form a card with no title, left out when there are none.
 */
export function splitTableRows(rows: TableRow[]): TableCard[] {
  const cards: TableCard[] = []
  for (const row of rows) {
    if (row.type === 'group') cards.push({ title: row.inline, rows: [] })
    else {
      if (cards.length === 0) cards.push({ title: null, rows: [] })
      cards[cards.length - 1].rows.push(row.cells)
    }
  }
  return cards.filter((card) => card.title || card.rows.length > 0)
}

/** Plain text of a body, for search matching. */
export function contentPlainText(body: string): string {
  return body
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|?[\s|:=-]*(-{3,}|={3,})[\s|:=-]*$/gm, '')
    .replace(new RegExp(String.raw`\{(?:${COLOR_NAMES})\s*:\s*([^{}]*?)\s*\}`, 'gi'), '$1')
    .replace(/==/g, '')
    .replace(/\|/g, ' ')
    .replace(/[*#>]/g, '')
}
