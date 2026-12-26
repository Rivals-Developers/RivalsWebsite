import { describe, expect, it } from 'vitest'
import { canPlayAt, filterSubs, parseAvailability, startsLabel, type AvailableSub } from './subs'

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
  estimated: false,
  high: false,
  immortal: false,
  season: null,
  allTime: null,
  agents: [],
  mainAgent: null,
  teamMatches: [],
  team: null,
  days: [0, 3],
  roles: ['Duelist'],
  earliestStart: null,
  latestStart: null,
  availableUntil: '2026-12-30T00:00:00Z',
  discord: null,
  canMessage: true,
  ...extra,
})

describe('parseAvailability', () => {
  it('reads days, roles, start times and duration', () => {
    expect(
      parseAvailability(
        form({
          days: ['3', '0', '3'],
          roles: ['Flex', 'Duelist', 'Flex'],
          earliest_start: '19',
          latest_start: '',
          duration: '14',
        }),
        NOW
      )
    ).toEqual({
      ok: true,
      value: {
        days: [0, 3],
        roles: ['Duelist', 'Flex'],
        earliest_start: 19,
        latest_start: null,
        available_until: '2026-12-30T18:00:00.000Z',
      },
    })
  })

  it.each([
    ['no days', { days: [] }],
    ['an unknown day', { days: '7' }],
    ['a blank day', { days: '' }],
    ['a duration not offered', { duration: '365' }],
    ['no roles', { roles: [] }],
    ['an unknown role', { roles: 'Healer' }],
    ['a start time not offered', { earliest_start: '3' }],
    ['start times the wrong way round', { earliest_start: '21', latest_start: '19' }],
  ])('refuses %s', (_, fields: Record<string, string | string[]>) => {
    const valid = { days: '1', roles: 'Flex', duration: '14' }
    expect(parseAvailability(form(valid), NOW).ok).toBe(true)
    expect(parseAvailability(form({ ...valid, ...fields }), NOW).ok).toBe(false)
  })
})

describe('canPlayAt', () => {
  // Monday 02:00 UTC is Sunday 8 PM in Central.
  const at = '2026-12-21T02:00:00Z'
  const when = (days: number[], earliestStart: number | null, latestStart: number | null) => ({
    days,
    earliestStart,
    latestStart,
  })

  it('uses the Central day, not the UTC one', () => {
    expect(canPlayAt(when([0], null, null), at)).toBe(true)
    expect(canPlayAt(when([1], null, null), at)).toBe(false)
  })

  it('includes both ends of the start times', () => {
    expect(canPlayAt(when([0], 20, 20), at)).toBe(true)
    expect(canPlayAt(when([0], 21, null), at)).toBe(false)
    expect(canPlayAt(when([0], null, 19), at)).toBe(false)
    expect(canPlayAt(when([0], null, 20), '2026-12-21T02:30:00Z')).toBe(false)
  })
})

describe('startsLabel', () => {
  it.each([
    [null, null, 'Any time'],
    [19, null, 'Starts from 7 PM'],
    [null, 12, 'Starts by 12 PM'],
    [11, 21, '11 AM to 9 PM starts'],
    [20, 20, '8 PM starts'],
  ])('%s to %s reads "%s"', (earliestStart, latestStart, text) => {
    expect(startsLabel({ earliestStart, latestStart })).toBe(text)
  })
})

describe('filterSubs', () => {
  const all = {
    minRank: '',
    maxRank: '',
    role: '' as const,
    day: null,
    scheduledAt: null,
    teamIds: [],
  }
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

  it('filters by day', () => {
    expect(names(filterSubs(subs, { ...all, day: 5 }))).toEqual(['immortal'])
  })

  it('filters by role, with Flex players fitting every role', () => {
    const roles = [
      sub('duelist'),
      sub('flex', { roles: ['Flex'] }),
      sub('both', { roles: ['Controller', 'Sentinel'] }),
      sub('unset', { roles: [] }),
    ]
    expect(names(filterSubs(roles, { ...all, role: 'Sentinel' }))).toEqual(['flex', 'both'])
    expect(names(filterSubs(roles, { ...all, role: 'Flex' }))).toEqual(['flex'])
  })

  it('leaves out players who can’t make the start of the match', () => {
    const late = sub('late', { earliestStart: 21 })
    expect(
      names(filterSubs([sub('any'), late], { ...all, scheduledAt: '2026-12-21T02:00:00Z' }))
    ).toEqual(['any'])
  })

  it('leaves out players on either team in the match', () => {
    const rival = sub('rival', { team: { id: 'team-b', name: 'Bravo' } })
    const other = sub('other', { team: { id: 'team-c', name: 'Charlie' } })
    const teammate = sub('teammate', { team: { id: 'team-a', name: 'Alpha' } })
    const free = sub('free', { team: null })
    expect(
      names(filterSubs([rival, teammate, other, free], { ...all, teamIds: ['team-b', 'team-a'] }))
    ).toEqual(['other', 'free'])
  })
})
