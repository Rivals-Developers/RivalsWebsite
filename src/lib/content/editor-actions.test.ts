import { describe, expect, it } from 'vitest'
import {
  colorSelection,
  imageMarkup,
  insertBlock,
  insertLink,
  prefixLines,
  wrapSelection,
  type TextEdit,
} from './editor-actions'

function apply(value: string, edit: TextEdit) {
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end)
  return { value: next, selected: next.slice(edit.select[0], edit.select[1]) }
}

describe('wrapSelection', () => {
  it('wraps the selection', () => {
    const value = 'make this bold'
    expect(apply(value, wrapSelection(value, 5, 9, '**', 'bold text'))).toEqual({
      value: 'make **this** bold',
      selected: 'this',
    })
  })

  it('inserts a selected placeholder when nothing is selected', () => {
    expect(apply('a ', wrapSelection('a ', 2, 2, '*', 'italic text'))).toEqual({
      value: 'a *italic text*',
      selected: 'italic text',
    })
  })

  it('unwraps text that is already wrapped', () => {
    const value = 'make **this** bold'
    expect(apply(value, wrapSelection(value, 7, 11, '**', 'x'))).toEqual({
      value: 'make this bold',
      selected: 'this',
    })
  })
})

describe('prefixLines', () => {
  it('turns every selected line into a bullet, skipping blanks', () => {
    const value = 'one\n\ntwo\nthree'
    expect(apply(value, prefixLines(value, 0, value.length, '- ')).value).toBe(
      '- one\n\n- two\n- three'
    )
  })

  it('numbers lines in order', () => {
    const value = 'a\nb'
    expect(
      apply(
        value,
        prefixLines(value, 0, 3, (i) => `${i + 1}. `)
      ).value
    ).toBe('1. a\n2. b')
  })

  it('swaps one marker for another and toggles off a repeated one', () => {
    const value = '- item'
    const quoted = apply(value, prefixLines(value, 2, 2, '> ')).value
    expect(quoted).toBe('> item')
    expect(apply(quoted, prefixLines(quoted, 3, 3, '> ')).value).toBe('item')
  })

  it('works on the caret line only, in the middle of a body', () => {
    const value = 'intro\nTitle here\noutro'
    expect(apply(value, prefixLines(value, 8, 8, '## ')).value).toBe('intro\n## Title here\noutro')
  })
})

describe('insertBlock', () => {
  it('surrounds a block with blank lines mid-paragraph', () => {
    const value = 'before after'
    const edit = insertBlock(value, 7, 7, imageMarkup('https://x/a.png', 'Caption'), 'Caption')
    expect(apply(value, edit)).toEqual({
      value: 'before \n\n![Caption](https://x/a.png)\n\nafter',
      selected: 'Caption',
    })
  })

  it('adds nothing extra at the start of an empty body', () => {
    expect(apply('', insertBlock('', 0, 0, '---')).value).toBe('---\n')
  })

  it('reuses blank lines that are already there', () => {
    const value = 'a\n\n\n\nb'
    expect(apply(value, insertBlock(value, 3, 3, '---')).value).toBe('a\n\n---\n\nb')
  })
})

describe('insertLink and imageMarkup', () => {
  it('uses the selection as link text, falling back to the address', () => {
    expect(apply('see here', insertLink('see here', 4, 8, 'https://x.com')).value).toBe(
      'see [here](https://x.com)'
    )
    expect(apply('', insertLink('', 0, 0, 'https://x.com')).value).toBe(
      '[https://x.com](https://x.com)'
    )
  })

  it('strips characters that would break image markup from captions', () => {
    expect(imageMarkup('/a.png', 'Round [3] (OT)')).toBe('![Round 3 OT](/a.png)')
  })
})

describe('colorSelection', () => {
  it('wraps the selection, or a placeholder, in a colour tag', () => {
    expect(apply('a TNT b', colorSelection('a TNT b', 2, 5, 'green'))).toEqual({
      value: 'a {green: TNT} b',
      selected: 'TNT',
    })
    expect(apply('', colorSelection('', 0, 0, 'red')).selected).toBe('coloured text')
  })

  it('swaps or removes the colour of already-coloured text', () => {
    const value = 'a {green: TNT} b'
    expect(apply(value, colorSelection(value, 10, 13, 'red'))).toEqual({
      value: 'a {red: TNT} b',
      selected: 'TNT',
    })
    expect(apply(value, colorSelection(value, 10, 13, null))).toEqual({
      value: 'a TNT b',
      selected: 'TNT',
    })
  })
})
