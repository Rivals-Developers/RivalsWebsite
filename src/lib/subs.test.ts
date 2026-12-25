import { describe, expect, it } from 'vitest'
import { filterSubs, matchWeekday, parseAvailability, type AvailableSub } from './subs'

const NOW = new Date('2026-12-16T18:00:00Z')

function form(fields: Record<string, string | string[]>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(fields))
    for (const v of [value].flat()) data.append(key, v)
  return data
}

const sub = (name: string, extra: Partial<AvailableSub> = {}): AvailableSub => ({
  profileId: name,
  name,
  riotId: null,
  rank: 'Gold 2',
  peakRank: null,
  oldRank: false,
  rating: 15,
  team: null,
  days: [0, 3],
  note: null,
  availableUntil: '2026-12-30T00:00:00Z',
  discord: null,
  canMessage: true,
  ...extra,
})

describe('parseAvailability', () => {
  it('reads days, note and duration', () => {
    expect(
      parseAvailability(form({ days: ['3', '0', '3'], note: ' Smokes ', duration: '14' }), NOW)
    ).toEqual({
      ok: true,
      value: { days: [0, 3], note: 'Smokes', available_until: '2026-12-30T18:00:00.000Z' },
    })
  })

  it.each([
    ['no days', { duration: '14' }],
    ['an unknown day', { days: '7', duration: '14' }],
    ['a blank day', { days: '', duration: '14' }],
    ['a duration not offered', { days: '1', duration: '365' }],
    ['a long note', { days: '1', duration: '7', note: 'x'.repeat(201) }],
  ])('refuses %s', (_, fields) => {
    expect(parseAvailability(form(fields), NOW).ok).toBe(false)
  })
})

describe('matchWeekday', () => {
  it('uses the Central day, not the UTC one', () => {
    // Monday 02:00 UTC is Sunday evening in Central.
    expect(matchWeekday('2026-12-21T02:00:00Z')).toBe(0)
  })
})

describe('filterSubs', () => {
  const all = { minRank: '', maxRank: '', maxRating: null, day: null, opponentId: null }
  const names = (subs: AvailableSub[]) => subs.map((s) => s.name)
  const subs = [
    sub('gold'),
    sub('immortal', { rank: 'Immortal 90RR', rating: 30, days: [5] }),
    sub('radiant', { rank: 'Radiant', rating: 40 }),
    sub('blank', { rank: null, rating: null }),
  ]

  it('keeps everyone without filters', () => {
    expect(filterSubs(subs, all)).toHaveLength(4)
  })

  it('filters by rank tier, both ends included', () => {
    expect(names(filterSubs(subs, { ...all, minRank: 'Immortal' }))).toEqual([
      'immortal',
      'radiant',
    ])
    expect(names(filterSubs(subs, { ...all, maxRank: 'Immortal' }))).toEqual(['gold', 'immortal'])
    expect(names(filterSubs(subs, { ...all, minRank: 'Radiant' }))).toEqual(['radiant'])
  })

  it('filters by rating, leaving out players without one', () => {
    expect(names(filterSubs(subs, { ...all, maxRating: 30 }))).toEqual(['gold', 'immortal'])
  })

  it('filters by day', () => {
    expect(names(filterSubs(subs, { ...all, day: 5 }))).toEqual(['immortal'])
  })

  it('leaves out players on the team being played', () => {
    const rival = sub('rival', { team: { id: 'team-b', name: 'Bravo' } })
    const other = sub('other', { team: { id: 'team-c', name: 'Charlie' } })
    const free = sub('free', { team: null })
    expect(names(filterSubs([rival, other, free], { ...all, opponentId: 'team-b' }))).toEqual([
      'other',
      'free',
    ])
  })
})
