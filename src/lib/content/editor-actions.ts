/**
 * What the article editor's toolbar buttons do to the text. Each function
 * takes the current value and selection and returns one replacement, which
 * the editor applies as a single undoable edit.
 */

export type TextEdit = {
  /** Range of the current value to replace. */
  start: number
  end: number
  text: string
  /** Selection afterwards, as positions in the new value. */
  select: [number, number]
}

/** `**bold**`, `*italic*`: wrap the selection, or a placeholder to type over. */
export function wrapSelection(
  value: string,
  start: number,
  end: number,
  marker: string,
  placeholder: string
): TextEdit {
  const selected = value.slice(start, end)
  // Pressing Bold on bold text takes the bold off.
  if (
    selected &&
    value.slice(start - marker.length, start) === marker &&
    value.slice(end, end + marker.length) === marker
  ) {
    return {
      start: start - marker.length,
      end: end + marker.length,
      text: selected,
      select: [start - marker.length, end - marker.length],
    }
  }
  const inner = selected || placeholder
  return {
    start,
    end,
    text: `${marker}${inner}${marker}`,
    select: [start + marker.length, start + marker.length + inner.length],
  }
}

/** Start and end of the whole lines a selection touches. */
function lineRange(value: string, start: number, end: number): [number, number] {
  const lineStart = value.lastIndexOf('\n', start - 1) + 1
  // A selection ending right after a newline does not include the next line.
  const effectiveEnd = end > start && value[end - 1] === '\n' ? end - 1 : end
  const next = value.indexOf('\n', effectiveEnd)
  return [lineStart, next === -1 ? value.length : next]
}

const LINE_MARKERS = /^(#{1,6}\s+|[-*•]\s+|\d+[.)]\s+|>\s?)/

/**
 * Headings, lists and notes: put `prefix` at the start of every selected line,
 * replacing any other line marker. If every line already has it, take it off.
 * `prefix` may be a function of the line's index, for numbered lists.
 */
export function prefixLines(
  value: string,
  start: number,
  end: number,
  prefix: string | ((index: number) => string)
): TextEdit {
  const [from, to] = lineRange(value, start, end)
  const lines = value.slice(from, to).split('\n')
  const prefixFor = (i: number) => (typeof prefix === 'string' ? prefix : prefix(i))
  const matches = (line: string, i: number) =>
    typeof prefix === 'string'
      ? line.startsWith(prefix)
      : // Any numbering counts as "already numbered".
        /^\d+[.)]\s+/.test(line) && prefixFor(i).trim().endsWith('.')

  const allHave = lines.every((line, i) => !line.trim() || matches(line, i))
  const text = lines
    .map((line, i) => {
      if (!line.trim()) return line
      const bare = line.replace(LINE_MARKERS, '')
      return allHave ? bare : `${prefixFor(i)}${bare}`
    })
    .join('\n')

  // Nothing selected on one line: keep the caret at the end of that line.
  const select: [number, number] =
    start === end && lines.length === 1
      ? [from + text.length, from + text.length]
      : [from, from + text.length]
  return { start: from, end: to, text, select }
}

/**
 * A block that must stand on its own lines (image, clip, table, divider):
 * inserted at the caret, replacing any selection, with blank lines around it.
 * `selectWithin` picks a part of the block to select afterwards, such as a
 * caption placeholder.
 */
export function insertBlock(
  value: string,
  start: number,
  end: number,
  block: string,
  selectWithin?: string
): TextEdit {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const lead =
    before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  const trail =
    after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
  const text = `${lead}${block}${trail}`

  const blockStart = start + lead.length
  const at = selectWithin ? block.indexOf(selectWithin) : -1
  const select: [number, number] =
    at >= 0
      ? [blockStart + at, blockStart + at + selectWithin!.length]
      : [blockStart + block.length + trail.length, blockStart + block.length + trail.length]
  return { start, end, text, select }
}

/** `[text](url)`: the selection becomes the link text. */
export function insertLink(
  value: string,
  start: number,
  end: number,
  url: string,
  label?: string
): TextEdit {
  const text = (label ?? '').trim() || value.slice(start, end) || url
  const markup = `[${text}](${url})`
  return { start, end, text: markup, select: [start + markup.length, start + markup.length] }
}

/** Square brackets and parentheses would end the markup early. */
export function cleanCaption(caption: string): string {
  return caption
    .replace(/[[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function imageMarkup(url: string, caption = ''): string {
  return `![${cleanCaption(caption)}](${url})`
}

export const TABLE_TEMPLATE = '| Column | Column |\n|---|---|\n| Cell | Cell |'

/**
 * `{green: text}`: colour the selection, or a placeholder to type over. When
 * the selection is already the inside of a colour tag, the tag is swapped for
 * `color`, or taken off when `color` is null.
 */
export function colorSelection(
  value: string,
  start: number,
  end: number,
  color: string | null
): TextEdit {
  const selected = value.slice(start, end)
  const before = /\{([a-z]+)\s*:\s*$/i.exec(value.slice(0, start))
  const after = /^\s*\}/.exec(value.slice(end))
  if (selected && before && after) {
    const open = color ? `{${color}: ` : ''
    const close = color ? '}' : ''
    const tagStart = start - before[0].length
    return {
      start: tagStart,
      end: end + after[0].length,
      text: `${open}${selected}${close}`,
      select: [tagStart + open.length, tagStart + open.length + selected.length],
    }
  }
  if (!color) return { start, end, text: selected, select: [start, end] }
  const inner = selected || 'coloured text'
  const open = `{${color}: `
  return {
    start,
    end,
    text: `${open}${inner}}`,
    select: [start + open.length, start + open.length + inner.length],
  }
}
