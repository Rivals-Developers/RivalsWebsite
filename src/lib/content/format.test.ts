import { describe, expect, it } from 'vitest'
import {
  claimHeadingIds,
  claimPageHeadingIds,
  contentPlainText,
  parseContent,
  parseInline,
  slugify,
  splitTableRows,
} from './format'
import { normalizeRulebook, normalizeFaq, validateSiteContent } from './documents'

describe('parseContent', () => {
  it('splits paragraphs, lists, headings and notes', () => {
    const blocks = parseContent(
      'Intro line one\nline two\n\n### Rules\n- a\n- b\n1. first\n2) second\n> Heads up\n> twice'
    )
    expect(blocks.map((b) => b.type)).toEqual(['p', 'h', 'ul', 'ol', 'note'])
    expect(blocks[0]).toMatchObject({
      type: 'p',
      lines: [[{ text: 'Intro line one' }], [{ text: 'line two' }]],
    })
    expect(blocks[2]).toMatchObject({ type: 'ul', items: [[{ text: 'a' }], [{ text: 'b' }]] })
    expect(blocks[4]).toMatchObject({
      type: 'note',
      lines: [[{ text: 'Heads up' }], [{ text: 'twice' }]],
    })
  })

  it('parses a table with a header, group rows and ragged rows', () => {
    const blocks = parseContent(
      [
        'Schedule:',
        '| Week | Dates |',
        '|---|:---:|',
        '| == Regular Season (8 Weeks) |',
        '| Week 1 | Jan. 3 - 9 |',
        '| Week 2 |',
        '| **Break** | Mar. 14 - 19 | extra |',
        'After',
      ].join('\n')
    )
    expect(blocks.map((b) => b.type)).toEqual(['p', 'table', 'p'])
    const table = blocks[1]
    if (table.type !== 'table') throw new Error('expected a table')
    expect(table.columns).toBe(3)
    expect(table.head).toEqual([
      [{ type: 'text', text: 'Week' }],
      [{ type: 'text', text: 'Dates' }],
      [],
    ])
    expect(table.rows[0]).toEqual({
      type: 'group',
      inline: [{ type: 'text', text: 'Regular Season (8 Weeks)' }],
    })
    expect(table.rows[2]).toEqual({
      type: 'cells',
      cells: [[{ type: 'text', text: 'Week 2' }], [], []],
    })
    expect(table.rows[3]).toMatchObject({ type: 'cells' })
    if (table.rows[3].type !== 'cells') throw new Error('expected cells')
    expect(table.rows[3].cells[0]).toEqual([{ type: 'bold', text: 'Break' }])
    expect(table.rows[3].cells).toHaveLength(3)
  })

  it('treats a table without a separator as headerless and keeps escaped pipes', () => {
    const [table] = parseContent('| a \\| b | c |\n|---|---|')
    if (table.type !== 'table') throw new Error('expected a table')
    // The separator only counts directly under the first row, which it is here.
    expect(table.head).toEqual([[{ type: 'text', text: 'a | b' }], [{ type: 'text', text: 'c' }]])
    const [plain] = parseContent('| x | y |\n| z | w |')
    if (plain.type !== 'table') throw new Error('expected a table')
    expect(plain.head).toBeNull()
    expect(plain.rows).toHaveLength(2)
  })

  it('splits tables apart at a blank line', () => {
    expect(parseContent('| a |\n\n| b |').map((b) => b.type)).toEqual(['table', 'table'])
  })

  it('handles Windows line endings', () => {
    expect(parseContent('a\r\n\r\nb').map((b) => b.type)).toEqual(['p', 'p'])
  })
})

describe('claimHeadingIds', () => {
  it('slugs heading text, ignoring formatting and links', () => {
    const ids = claimHeadingIds(
      'Intro\n### 4.2 Map Veto!\ntext\n### **Late** [arrival](/x)\n### !!!',
      new Set()
    )
    expect(ids).toEqual(['4-2-map-veto', 'late-arrival', 'heading'])
  })

  it('never reuses an id already taken on the page or in the body', () => {
    const used = new Set(['forfeits'])
    expect(claimHeadingIds('### Forfeits\n### Forfeits', used)).toEqual([
      'forfeits-2',
      'forfeits-3',
    ])
    expect(claimHeadingIds('### Forfeits', used)).toEqual(['forfeits-4'])
    expect(claimHeadingIds('No headings here', used)).toEqual([])
  })

  it('shares one id pool across a page', () => {
    const ids = claimPageHeadingIds(
      [
        ['intro', '### Overtime'],
        ['a', '### Overtime\n### Pauses'],
      ],
      ['overtime']
    )
    expect(ids.get('intro')).toEqual(['overtime-2'])
    expect(ids.get('a')).toEqual(['overtime-3', 'pauses'])
  })

  it('keeps hash links as in-page links', () => {
    expect(parseInline('[see](#map-veto)')[0]).toEqual({
      type: 'link',
      text: 'see',
      href: '#map-veto',
      external: false,
    })
  })
})

describe('slugify', () => {
  it('strips accents and does not end on a dash when truncated', () => {
    expect(slugify('Équipe Rôle')).toBe('equipe-role')
    expect(slugify('abc def', 4)).toBe('abc')
  })
})

describe('parseInline', () => {
  it('parses bold, italic and safe links', () => {
    expect(parseInline('**Bold** and *it* see [rules](/rulebook)')).toEqual([
      { type: 'bold', text: 'Bold' },
      { type: 'text', text: ' and ' },
      { type: 'italic', text: 'it' },
      { type: 'text', text: ' see ' },
      { type: 'link', text: 'rules', href: '/rulebook', external: false },
    ])
  })

  it('leaves unsafe link schemes as plain text', () => {
    expect(parseInline('[x](javascript:alert(1))')[0].type).toBe('text')
  })

  it('colours text from the palette, with formatting inside', () => {
    expect(parseInline('Status: {Green: **Signed**}!')).toEqual([
      { type: 'text', text: 'Status: ' },
      {
        type: 'color',
        color: 'green',
        text: 'Signed',
        inline: [{ type: 'bold', text: 'Signed' }],
      },
      { type: 'text', text: '!' },
    ])
  })

  it('leaves unknown colours and raw CSS as plain text', () => {
    expect(parseInline('{magenta: x} {#f00: y} {red; z}')).toEqual([
      { type: 'text', text: '{magenta: x} {#f00: y} {red; z}' },
    ])
  })

  it('colours a table cell and drops the tag from plain text', () => {
    const [table] = parseContent('| Player | Status |\n|---|---|\n| TNT | {green: Very likely} |')
    expect(table.type === 'table' && table.rows[0]).toMatchObject({
      cells: [[{ text: 'TNT' }], [{ type: 'color', color: 'green', text: 'Very likely' }]],
    })
    expect(contentPlainText('{red: Very unlikely}')).toBe('Very unlikely')
  })
})

describe('normalizeRulebook', () => {
  it('fills missing anchors from titles and de-duplicates them', () => {
    const doc = normalizeRulebook({
      sections: [
        { title: 'Match Rules', body: '', subsections: [{ title: 'Overtime' }] },
        { title: 'Match Rules', anchor: '' },
        { title: '', anchor: 'Custom Anchor!' },
      ],
    })
    expect(doc.sections.map((s) => s.anchor)).toEqual([
      'match-rules',
      'match-rules-2',
      'custom-anchor',
    ])
    expect(doc.sections[0].subsections[0].anchor).toBe('overtime')
    expect(doc.sections.every((s) => s.key.length > 0)).toBe(true)
  })

  it('keeps a third level of rules and gives them anchors', () => {
    const doc = normalizeRulebook({
      sections: [
        {
          title: 'Teams',
          subsections: [{ title: 'Penalties', subsections: [{ title: 'Disqualification' }] }],
        },
      ],
    })
    const clause = doc.sections[0].subsections[0].subsections[0]
    expect(clause).toMatchObject({ title: 'Disqualification', anchor: 'disqualification' })
    // Old saves have no third level; it reads as an empty list.
    const old = normalizeRulebook({ sections: [{ title: 'A', subsections: [{ title: 'B' }] }] })
    expect(old.sections[0].subsections[0].subsections).toEqual([])
  })

  it('survives garbage input', () => {
    expect(normalizeRulebook(null)).toEqual({
      published: false,
      publishAt: null,
      intro: '',
      sections: [],
    })
    expect(normalizeFaq('nope')).toEqual({
      published: false,
      publishAt: null,
      intro: '',
      categories: [],
    })
  })

  it('stays unpublished unless explicitly published', () => {
    expect(normalizeRulebook({ sections: [{ title: 'Ok' }] }).published).toBe(false)
    expect(normalizeFaq({ published: 'yes' }).published).toBe(false)
    expect(normalizeRulebook({ published: true }).published).toBe(true)
    expect(normalizeFaq({ published: true }).published).toBe(true)
  })

  it('publishes itself once the scheduled time passes', () => {
    const past = new Date(Date.now() - 60_000).toISOString()
    const future = new Date(Date.now() + 60_000).toISOString()
    expect(normalizeRulebook({ publishAt: past }).published).toBe(true)
    expect(normalizeFaq({ publishAt: future }).published).toBe(false)
    expect(normalizeFaq({ publishAt: future }).publishAt).toBe(future)
    expect(normalizeRulebook({ publishAt: 'soon' }).publishAt).toBe(null)
  })
})

describe('validateSiteContent', () => {
  it('requires titles and questions', () => {
    const faq = normalizeFaq({ categories: [{ title: '', entries: [{ question: '' }] }] })
    expect(validateSiteContent('faq', faq)).toHaveLength(2)
    const rulebook = normalizeRulebook({ sections: [{ title: 'Ok' }] })
    expect(validateSiteContent('rulebook', rulebook)).toEqual([])
  })
})

describe('media and article syntax', () => {
  it('reads ## as a large heading and ### as a small one', () => {
    const blocks = parseContent('## Big\n### Small\n#### Smaller')
    expect(blocks).toMatchObject([
      { type: 'h', level: 2 },
      { type: 'h', level: 3 },
      { type: 'h', level: 3 },
    ])
  })

  it('parses an image line with and without a caption', () => {
    const [captioned, bare] = parseContent(
      '![The **final** round](https://cdn.example.com/a.png)\n![](/images/b.webp)'
    )
    expect(captioned).toMatchObject({
      type: 'image',
      src: 'https://cdn.example.com/a.png',
      alt: 'The final round',
    })
    expect(bare).toMatchObject({ type: 'image', src: '/images/b.webp', caption: [], alt: '' })
  })

  it('never turns an unsafe image source into an image', () => {
    for (const src of [
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '//evil.example/x.png',
    ]) {
      expect(parseContent(`![x](${src})`)[0].type).toBe('p')
    }
  })

  it('embeds a supported clip link alone on a line', () => {
    const blocks = parseContent(
      'Watch this:\nhttps://youtu.be/dQw4w9WgXcQ\n\nhttps://example.com/page'
    )
    expect(blocks.map((b) => b.type)).toEqual(['p', 'clip', 'p'])
    expect(blocks[1]).toEqual({ type: 'clip', url: 'https://youtu.be/dQw4w9WgXcQ' })
  })

  it('does not embed a clip link inside a sentence', () => {
    expect(parseContent('See https://youtu.be/dQw4w9WgXcQ for more')[0].type).toBe('p')
  })

  it('splits a |===| table into one small table per group', () => {
    const [table] = parseContent(
      '| Player | Status |\n|===|===|\n| loose | x |\n| == A |\n| a1 | S |\n| == Empty |\n| == B |\n| b1 | C |'
    )
    expect(table).toMatchObject({
      type: 'table',
      split: true,
      head: [[{ text: 'Player' }], [{ text: 'Status' }]],
    })
    if (table.type !== 'table') throw new Error('expected a table')
    expect(splitTableRows(table.rows)).toEqual([
      { title: null, rows: [[[{ type: 'text', text: 'loose' }], [{ type: 'text', text: 'x' }]]] },
      {
        title: [{ type: 'text', text: 'A' }],
        rows: [[[{ type: 'text', text: 'a1' }], [{ type: 'text', text: 'S' }]]],
      },
      { title: [{ type: 'text', text: 'Empty' }], rows: [] },
      {
        title: [{ type: 'text', text: 'B' }],
        rows: [[[{ type: 'text', text: 'b1' }], [{ type: 'text', text: 'C' }]]],
      },
    ])
    expect(parseContent('| a |\n|---|\n| b |')[0]).toMatchObject({ split: false })
  })

  it('reads --- as a divider outside tables only', () => {
    expect(parseContent('a\n---\nb').map((b) => b.type)).toEqual(['p', 'divider', 'p'])
    expect(parseContent('| a |\n|---|\n| b |').map((b) => b.type)).toEqual(['table'])
  })

  it('links bare addresses and leaves sentence punctuation outside', () => {
    expect(parseInline('Go to https://example.com/x.')).toEqual([
      { type: 'text', text: 'Go to ' },
      {
        type: 'link',
        text: 'https://example.com/x',
        href: 'https://example.com/x',
        external: true,
      },
      { type: 'text', text: '.' },
    ])
    // An explicit link keeps its own text.
    expect(parseInline('[site](https://example.com)')).toMatchObject([
      { type: 'link', text: 'site', href: 'https://example.com' },
    ])
  })
})
