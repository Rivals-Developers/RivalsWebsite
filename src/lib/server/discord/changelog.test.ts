import { describe, expect, it } from 'vitest'
import { normalizeFaq, normalizeRulebook } from '#lib/content/documents.ts'
import { changelogPayloads, diffSiteContent } from './changelog'

const sub = (key: string, title: string, body: string, hidden = false) => ({
  key,
  title,
  body,
  hidden,
})

const rulebook = (subsections: ReturnType<typeof sub>[], published = true) =>
  normalizeRulebook({
    published,
    sections: [
      { key: 's1', title: 'Overview', body: 'Intro' },
      { key: 's2', title: 'Teams', body: 'Team rules', subsections },
    ],
  })

describe('diffSiteContent', () => {
  it('reports added, changed, renamed and removed visible rules with their numbers', () => {
    const before = rulebook([
      sub('a', 'Roster Size', 'Five players.'),
      sub('b', 'Penalty', 'Old text.'),
      sub('c', 'Coaches', 'One coach.'),
      sub('d', 'Gone', 'Bye.'),
    ])
    const after = rulebook([
      sub('a', 'Roster Size', 'Five players.'),
      sub('b', 'Team Disqualification Penalty', 'New text.'),
      sub('c', 'Coach Rules', 'One coach.'),
      sub('e', 'Transfers', 'During the window.'),
    ])
    expect(diffSiteContent('rulebook', before, after)).toEqual([
      { kind: 'Changed', label: '2.2', title: 'Team Disqualification Penalty', body: 'New text.' },
      { kind: 'Renamed', label: '2.3', title: 'Coach Rules', body: '', previousTitle: 'Coaches' },
      { kind: 'Added', label: '2.4', title: 'Transfers', body: 'During the window.' },
      { kind: 'Removed', label: '2.4', title: 'Gone', body: '' },
    ])
  })

  it('ignores hidden drafts and reorders, and treats un-hiding as added', () => {
    const before = rulebook([sub('a', 'A', 'x'), sub('b', 'B', 'y'), sub('h', 'Draft', 'z', true)])
    const after = rulebook([sub('b', 'B', 'y'), sub('a', 'A', 'x'), sub('h', 'Draft', 'z2', true)])
    expect(diffSiteContent('rulebook', before, after)).toEqual([])

    const shown = rulebook([sub('a', 'A', 'x'), sub('b', 'B', 'y'), sub('h', 'Draft', 'z')])
    expect(diffSiteContent('rulebook', before, shown)).toEqual([
      { kind: 'Added', label: '2.3', title: 'Draft', body: 'z' },
    ])
  })

  it('posts nothing until the document is published, including the first publish', () => {
    const draft = rulebook([sub('a', 'A', 'x')], false)
    const live = rulebook([sub('a', 'A', 'changed')])
    expect(diffSiteContent('rulebook', null, live)).toEqual([])
    expect(diffSiteContent('rulebook', draft, live)).toEqual([])
    expect(diffSiteContent('rulebook', live, rulebook([sub('a', 'A', 'y')], false))).toEqual([])
  })

  it('numbers third-level rules as 6.2.1', () => {
    const doc = (body: string, hidden = false) =>
      rulebook([
        {
          ...sub('a', 'Penalties', 'Intro'),
          subsections: [
            sub('x', 'Hidden draft', 'z', true),
            sub('b', 'Team Disqualification Penalty', body, hidden),
          ],
        } as ReturnType<typeof sub>,
      ])
    expect(diffSiteContent('rulebook', doc('Old.'), doc('New.'))).toEqual([
      { kind: 'Changed', label: '2.1.1', title: 'Team Disqualification Penalty', body: 'New.' },
    ])
    expect(diffSiteContent('rulebook', doc('Old.'), doc('Old.', true))).toEqual([
      { kind: 'Removed', label: '2.1.1', title: 'Team Disqualification Penalty', body: '' },
    ])
  })

  it('labels FAQ questions by category', () => {
    const faq = (answer: string) =>
      normalizeFaq({
        published: true,
        categories: [
          { key: 'c', title: 'Teams', entries: [{ key: 'q', question: 'Can I swap?', answer }] },
        ],
      })
    expect(diffSiteContent('faq', faq('No.'), faq('Yes, in the window.'))).toEqual([
      { kind: 'Changed', label: 'Teams', title: 'Can I swap?', body: 'Yes, in the window.' },
    ])
  })
})

describe('changelogPayloads', () => {
  it('formats each change as a bold numbered heading over the new text', () => {
    const [payload] = changelogPayloads(
      'rulebook',
      [
        {
          kind: 'Changed',
          label: '6.2.1',
          title: 'Team Disqualification Penalty',
          body: 'Even if a player has a disqualification penalty, they can still join a team.',
        },
      ],
      'https://rivals.test'
    )
    expect(payload.content).toBe(
      [
        '## Rulebook Update',
        '',
        '**6.2.1    Team Disqualification Penalty Changed**',
        'Even if a player has a disqualification penalty, they can still join a team.',
        '',
        'Full Rulebook: <https://rivals.test/rulebook>',
      ].join('\n')
    )
  })

  it('splits long changelogs under the 2000-character limit', () => {
    const changes = Array.from({ length: 6 }, (_, i) => ({
      kind: 'Added' as const,
      label: `${i + 1}`,
      title: `Rule ${i + 1}`,
      body: 'x'.repeat(1800),
    }))
    const payloads = changelogPayloads('rulebook', changes, 'https://rivals.test')
    expect(payloads.length).toBeGreaterThan(1)
    for (const p of payloads) expect(p.content!.length).toBeLessThanOrEqual(2000)
    expect(payloads.at(-1)!.content).toContain('<https://rivals.test/rulebook>')
  })

  it('returns nothing when nothing changed', () => {
    expect(changelogPayloads('faq', [], 'https://rivals.test')).toEqual([])
  })
})
