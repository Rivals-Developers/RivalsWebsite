import { describe, expect, it } from 'vitest'
import { parseEdit, parseOffer, parsePost } from './input'

const now = new Date('2026-12-10T12:00:00Z')
const form = (entries: [string, string][]) => {
  const f = new FormData()
  for (const [k, v] of entries) f.append(k, v)
  return f
}
const post = (over: Record<string, string> = {}, maps: string[] = []) =>
  parsePost(
    form([
      ...Object.entries({
        window_start: '2026-12-10T18:00:00Z',
        window_end: '2026-12-10T22:00:00Z',
        map_count: '2',
        note: '',
        ...over,
      }),
      ...maps.map((m): [string, string] => ['maps', m]),
    ]),
    now
  )

describe('parsePost', () => {
  it('accepts a valid request', () => {
    const r = post({}, ['Bind', 'Haven'])
    expect(r.ok && r.value.maps).toEqual(['Bind', 'Haven'])
  })
  it('rejects a backwards or finished window', () => {
    expect(post({ window_end: '2026-12-10T17:00:00Z' }).ok).toBe(false)
    expect(
      post({ window_start: '2026-12-09T10:00:00Z', window_end: '2026-12-09T11:00:00Z' }).ok
    ).toBe(false)
    expect(post({ window_start: 'garbage' }).ok).toBe(false)
  })
  it('rejects overly long or far-future windows', () => {
    expect(
      post({ window_start: '2026-12-10T18:00:00Z', window_end: '2026-12-11T06:01:00Z' }).ok
    ).toBe(false)
    expect(
      post({ window_start: '2026-12-10T18:00:00Z', window_end: '2026-12-11T06:00:00Z' }).ok
    ).toBe(true)
    expect(
      post({ window_start: '2026-12-25T18:00:00Z', window_end: '2026-12-25T20:00:00Z' }).ok
    ).toBe(false)
  })
  it('rejects bad map counts and maps', () => {
    expect(post({ map_count: '0' }).ok).toBe(false)
    expect(post({ map_count: '11' }).ok).toBe(false)
    expect(post({ map_count: '10' }).ok).toBe(true)
    expect(post({ map_count: '1.5' }).ok).toBe(false)
    expect(post({}, ['Dust2']).ok).toBe(false)
    expect(post({}, ['Bind', 'Bind']).ok).toBe(false)
    expect(post({ map_count: '1' }, ['Bind', 'Haven']).ok).toBe(true)
  })
  it('accepts any map in the given map list, in the pool or not', () => {
    const f = form([
      ['window_start', '2026-12-10T18:00:00Z'],
      ['window_end', '2026-12-10T22:00:00Z'],
      ['map_count', '2'],
      ['maps', 'Ascent'],
      ['maps', 'Bind'],
    ])
    expect(parsePost(f, now, ['Ascent', 'Bind', 'Haven']).ok).toBe(true)
    expect(parsePost(f, now, ['Bind', 'Haven']).ok).toBe(false)
  })
  it('caps the note', () => {
    expect(post({ note: 'x'.repeat(501) }).ok).toBe(false)
  })
  it('keeps a trimmed time crunch note and caps it', () => {
    const r = post({ time_crunch: '  out by 9:30  ' })
    expect(r.ok && r.value.time_crunch).toBe('out by 9:30')
    const none = post({})
    expect(none.ok && none.value.time_crunch).toBe('')
    expect(post({ time_crunch: 'x'.repeat(201) }).ok).toBe(false)
  })
})

describe('parseOffer', () => {
  it('needs a request and a valid time', () => {
    expect(
      parseOffer(
        form([
          ['request_id', 'r1'],
          ['proposed_at', '2026-12-10T19:00:00Z'],
          ['block_count', '2'],
        ])
      ).ok
    ).toBe(true)
    expect(
      parseOffer(
        form([
          ['request_id', 'r1'],
          ['proposed_at', 'nope'],
        ])
      ).ok
    ).toBe(false)
    expect(parseOffer(form([['proposed_at', '2026-12-10T19:00:00Z']])).ok).toBe(false)
  })
  it('needs a duration, so the length check against the window always runs', () => {
    expect(
      parseOffer(
        form([
          ['request_id', 'r1'],
          ['proposed_at', '2026-12-10T19:00:00Z'],
        ])
      ).ok
    ).toBe(false)
  })
})

describe('parseEdit', () => {
  const edit = (entries: [string, string][]) =>
    parseEdit(
      form([
        ['window_start', '2026-12-10T18:00:00Z'],
        ['window_end', '2026-12-10T22:00:00Z'],
        ['map_count', '10'],
        ...entries,
      ]),
      now
    )
  it('needs the request and keeps the post checks, with the doubled map limit', () => {
    const r = edit([['request_id', 'abc']])
    expect(r.ok && r.value.request_id).toBe('abc')
    expect(r.ok && r.value.map_count).toBe(10)
    expect(edit([]).ok).toBe(false)
    expect(
      edit([
        ['request_id', 'abc'],
        ['maps', 'Dust2'],
      ]).ok
    ).toBe(false)
  })
})

describe('parsePost map choices', () => {
  it('accepts more maps than the map count, as choices, but not a map twice', () => {
    const f = (maps: string[]) =>
      parsePost(
        form([
          ['window_start', '2026-12-10T18:00:00Z'],
          ['window_end', '2026-12-10T20:00:00Z'],
          ['map_count', '1'],
          ...maps.map((m): [string, string] => ['maps', m]),
        ]),
        now
      )
    const ok = f(['Haven', 'Bind', 'Split'])
    expect(ok.ok && ok.value).toMatchObject({ map_count: 1, maps: ['Haven', 'Bind', 'Split'] })
    expect(f(['Haven', 'Haven']).ok).toBe(false)
  })
})
