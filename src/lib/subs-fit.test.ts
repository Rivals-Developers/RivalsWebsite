import { describe, expect, it } from 'vitest'
import { byFit, fitOf, lineupOf, missingPick, neededSub } from './subs-fit'

const LIMITS = { minTotal: 94, maxTotal: 99, maxHighTotal: 63, maxImmortals: 3 }
const player = (id: string, rating: number | null = 19, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  rating,
  high: false,
  immortal: false,
  ...extra,
})
const sub = (rating: number | null, extra = {}) => ({
  ...player('sub', rating),
  estimated: false,
  teamMatches: [] as { scheduledAt: string; bestOf: number; opponent: string }[],
  ...extra,
})
const five = ['a', 'b', 'c', 'd', 'e'].map((id) => player(id))
// The four who stay total 76, so a sub fits from 18 to 23.
const ready = lineupOf(five, 'e', [])
const match = { scheduledAt: '2026-12-21T01:00:00Z', bestOf: 3 } // 7 PM Central
const fit = (s: ReturnType<typeof sub>, lineup = ready) => fitOf(s, match, lineup, LIMITS)

describe('lineupOf', () => {
  it('fills in the other four of a five-player roster', () => {
    expect(ready).toEqual({ status: 'ready', others: five.slice(0, 4) })
  })

  it('waits for who’s out, ignoring anyone not on the roster', () => {
    expect(lineupOf(five, '', []).status).toBe('pick-out')
    expect(lineupOf(five, 'stranger', []).status).toBe('pick-out')
  })

  it('has a bigger roster pick exactly four, never the player who’s out', () => {
    const seven = [...five, player('f'), player('g')]
    expect(lineupOf(seven, 'a', []).status).toBe('pick-playing')
    expect(lineupOf(seven, 'a', ['a', 'b', 'c', 'd']).status).toBe('pick-playing')
    expect(lineupOf(seven, 'a', ['b', 'c', 'd', 'e', 'f']).status).toBe('pick-playing')
    expect(lineupOf(seven, 'a', ['b', 'c', 'f', 'g'])).toMatchObject({
      status: 'ready',
      others: [{ id: 'b' }, { id: 'c' }, { id: 'f' }, { id: 'g' }],
    })
  })

  it('says when the roster is too small', () => {
    expect(lineupOf(five.slice(1), 'b', []).status).toBe('short')
  })
})

describe('fitOf', () => {
  it.each([
    [18, 'yes', 'Fits, 94.00', 'Total rating 94.00 fits.'],
    [23, 'yes', 'Fits, 99.00', 'Total rating 99.00 fits.'],
    [24.4, 'no', 'Over, 100.40', 'Over the cap. Total rating 100.40 is over 99 by 1.40.'],
    [
      17.5,
      'no',
      'Under, 93.50',
      'Under the minimum. Total rating 93.50 is 0.50 short of the 94 minimum.',
    ],
  ])('rates a %d sub "%s"', (rating, kind, tag, text) => {
    expect(fit(sub(rating))).toEqual({ kind, tag, text })
  })

  it('names the Immortal limits, and every limit broken at once', () => {
    const high = lineupOf(
      [1, 2, 3]
        .map((n) => player(`h${n}`, 21, { high: true, immortal: true }))
        .concat([player('low', 13), player('out')]),
      'out',
      []
    )
    expect(fit(sub(20, { immortal: true }), high)).toEqual({
      kind: 'no',
      tag: 'Over a limit',
      text: 'Too many Immortals. 4 players peaked Immortal; no more than 3 can play at once.',
    })
    const text = fit(sub(24, { high: true }), high)!.text
    expect(text).toContain('Total rating 100.00 is over 99 by 1.00.')
    expect(text).toContain(
      'Over the Immortal-level limit. Players who count toward it total 87.00, over the 63 limit by 24.00.'
    )
  })

  it('only warns when the rating is an estimate or missing', () => {
    expect(fit(sub(24.4, { estimated: true }))).toEqual({
      kind: 'unsure',
      tag: 'Estimate, 100.40',
      text: 'Over the cap. Total rating 100.40 is over 99 by 1.40. Their rating is an estimate, so check with an admin.',
    })
    expect(fit(sub(20, { estimated: true }))!.text).toContain('Total rating 96.00 fits.')
    expect(fit(sub(null))).toEqual({
      kind: 'unsure',
      tag: 'No rating',
      text: 'No rating. Check with an admin.',
    })
  })

  it('says who on the roster has no rating', () => {
    const lineup = lineupOf([...five.slice(1), player('new', null)], 'b', [])
    expect(fit(sub(20), lineup)).toEqual({
      kind: 'unsure',
      tag: 'Can’t check',
      text: 'Can’t check the fit: NEW has no rating. Tell an admin.',
    })
  })

  it('has nothing to say before the lineup is picked or ratings are released', () => {
    expect(fit(sub(20), lineupOf(five, '', []))).toBeNull()
    expect(fitOf(sub(20), match, ready, null)).toBeNull()
  })

  it.each([
    ['starts during it', '2026-12-21T03:59:00Z', 1, true],
    ['starts as it ends', '2026-12-21T04:00:00Z', 1, false],
    ['is still going when it starts', '2026-12-20T23:00:00Z', 3, true],
    ['ends as it starts', '2026-12-21T00:00:00Z', 1, false],
    ['is a long one from earlier', '2026-12-20T20:30:00Z', 5, true],
  ])('blocks a sub whose own match %s', (_, scheduledAt, bestOf, blocked) => {
    const busy = sub(20, { teamMatches: [{ scheduledAt, bestOf, opponent: 'Harbor Lights' }] })
    expect(fit(busy)!.kind).toBe(blocked ? 'no' : 'yes')
  })

  it('names the match, even before a lineup or ratings, along with any limit broken', () => {
    const teamMatches = [{ ...match, opponent: 'Harbor Lights' }]
    const text = 'Their team plays Harbor Lights at 7:00 PM CT.'
    expect(fitOf(sub(20, { teamMatches }), match, lineupOf(five, '', []), null)).toEqual({
      kind: 'no',
      tag: 'Busy',
      text,
    })
    expect(fit(sub(24.4, { teamMatches }))!.text).toBe(
      `${text} Over the cap. Total rating 100.40 is over 99 by 1.40.`
    )
    expect(fit(sub(null, { teamMatches }))).toEqual({ kind: 'no', tag: 'Busy', text })
  })
})

it('missingPick only asks for a lineup once ratings are released', () => {
  const noOne = lineupOf(five, '', [])
  expect(missingPick(noOne, LIMITS)).toBe('Pick who’s out first.')
  expect(missingPick(noOne, null)).toBeNull()
  expect(missingPick(ready, LIMITS)).toBeNull()
  expect(missingPick(lineupOf(five.slice(1), '', []), LIMITS)).toBeNull()
})

it('byFit puts subs who fit first, then unsure ones, highest rating first', () => {
  const row = (name: string, kind: 'yes' | 'unsure' | 'no', rating: number | null) => ({
    fit: { kind, text: '', tag: '' },
    sub: { name, rating },
  })
  const rows = [
    row('over', 'no', 25),
    row('unknown', 'unsure', null),
    row('low', 'yes', 18),
    row('estimate', 'unsure', 24),
    row('high', 'yes', 22),
  ]
  expect(rows.sort(byFit).map((r) => r.sub.name)).toEqual([
    'high',
    'low',
    'estimate',
    'unknown',
    'over',
  ])
})

describe('neededSub', () => {
  const four = (extra: object[] = []) =>
    [0, 1, 2, 3].map((n) => player(`p${n}`, 19, extra[n] ?? {}))

  it('gives the ratings that fit, and they do', () => {
    expect(neededSub(four(), LIMITS)).toBe('You need a sub rated 18.00 to 23.00.')
    expect([17.99, 18, 23, 23.01].map((rating) => fit(sub(rating))!.kind)).toEqual([
      'no',
      'yes',
      'yes',
      'no',
    ])
  })

  it('adds the Immortal limits the four are up against', () => {
    const immortal = { immortal: true }
    expect(neededSub(four([immortal, immortal, immortal]), LIMITS)).toBe(
      'You need a sub rated 18.00 to 23.00 who hasn’t peaked Immortal.'
    )
    const high = { high: true }
    // 38 of 63 is left at 25, over what the total allows.
    expect(neededSub(four([high, high]), LIMITS)).toBe('You need a sub rated 18.00 to 23.00.')
    expect(neededSub(four([high, high, high]), LIMITS)).toBe(
      'You need a sub rated 18.00 to 23.00 who isn’t Immortal-level.'
    )
    expect(neededSub(four([high, high]), { ...LIMITS, maxHighTotal: 58 })).toBe(
      'You need a sub rated 18.00 to 23.00, or up to 20.00 if they’re Immortal-level.'
    )
  })

  it('says when the four already break a limit', () => {
    const none = 'The other four are already over a limit, so no sub can fit.'
    const immortal = { immortal: true }
    expect(neededSub(four([immortal, immortal, immortal, immortal]), LIMITS)).toBe(none)
    const high = { high: true }
    expect(neededSub(four([high, high, high, high]), LIMITS)).toBe(none)
    expect(neededSub(four(), { ...LIMITS, maxTotal: 76 })).toBe(none)
  })
})
