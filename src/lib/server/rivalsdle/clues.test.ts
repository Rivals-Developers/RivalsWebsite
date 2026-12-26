import { expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: {} }))

import { buildCluePlayers, type ClueSource } from './clues'

const team = (id: string, name: string, season: string, over = {}) => ({
  id,
  name,
  tag: name.slice(0, 2),
  logo: null,
  approved: true,
  seasonId: season,
  ...over,
})
const stint = (
  profileId: string,
  t: ReturnType<typeof team>,
  joined = '2026-01-01',
  left = null
) => ({
  profileId,
  joinedAt: joined,
  leftAt: left as string | null,
  team: t,
})
const source = (over: Partial<ClueSource> = {}): ClueSource => ({
  career: [{ profileId: 'p', maps: 10, acs: 200.6 }],
  names: new Map([
    ['p', 'Pixel'],
    ['q', 'Quill'],
  ]),
  seasons: new Map([
    ['s5', 5],
    ['s6', 6],
  ]),
  stints: [],
  finishes: new Map(),
  agentMaps: [],
  signupRanks: [],
  otherRanks: [],
  ...over,
})
const one = (over: Partial<ClueSource>) => buildCluePlayers(source(over))[0]

it('takes players with 10 or more career maps who have a name', () => {
  const career = [
    { profileId: 'p', maps: 10, acs: 200.6 },
    { profileId: 'q', maps: 9, acs: 250 },
    { profileId: 'nameless', maps: 50, acs: 250 },
  ]
  expect(buildCluePlayers(source({ career }))).toEqual([
    {
      id: 'p',
      name: 'Pixel',
      team: null,
      teamIds: [],
      agents: [],
      rank: null,
      season: null,
      acs: 201,
      finish: null,
    },
  ])
})

it('reads the latest team, the first season and the best finish from the Rivals rosters', () => {
  const player = one({
    stints: [
      stint('p', team('old', 'Old Guard', 's5')),
      stint('p', team('new', 'New Wave', 's6')),
      stint('p', team('mid', 'Moved On', 's6'), '2025-12-01'),
    ],
    finishes: new Map([
      ['old', 6],
      ['new', 2],
    ]),
  })
  expect(player).toMatchObject({ team: { name: 'New Wave', tag: 'Ne' }, season: 5, finish: 2 })
  expect(player.teamIds.sort()).toEqual(['mid', 'new', 'old'])
})

it('ignores side leagues, unapproved teams and roster mistakes fixed within a day', () => {
  const player = one({
    stints: [
      stint('p', team('x', 'Side League', 'external')),
      stint('p', team('y', 'Unapproved', 's6', { approved: false })),
      stint(
        'p',
        team('z', 'Mistake', 's6'),
        '2026-01-01T00:00:00Z',
        '2026-01-01T02:00:00Z' as never
      ),
    ],
  })
  expect(player).toMatchObject({ team: null, teamIds: [], season: null })
})

it('orders agents by maps played, keeps three, and counts one agent once however it is written', () => {
  const plays = ['Jett', 'Raze', 'Raze', 'KAY/O', 'kayo', 'Kay/O', 'Sova', 'Sova', '']
  const agentMaps = plays.map((agents) => ({ profileId: 'p', agents }))
  expect(one({ agentMaps }).agents).toEqual(['KAY/O', 'Raze', 'Sova'])
})

it('uses the newest signup peak, and only without one the best rank on record', () => {
  const otherRanks = [
    { profileId: 'p', rank: 'Diamond 3' },
    { profileId: 'p', rank: 'Immortal 90RR' },
  ]
  expect(one({ otherRanks }).rank).toBe('Immortal 2')
  const signupRanks = [
    { profileId: 'p', rank: 'Ascendant 1' },
    { profileId: 'p', rank: 'Radiant' },
  ]
  expect(one({ otherRanks, signupRanks }).rank).toBe('Ascendant 1')
  expect(
    one({
      otherRanks,
      signupRanks: [
        { profileId: 'p', rank: '' },
        { profileId: 'p', rank: 'Unranked' },
      ],
    }).rank
  ).toBe('Immortal 2')
  expect(
    one({
      otherRanks,
      signupRanks: [
        { profileId: 'p', rank: 'Unranked' },
        { profileId: 'p', rank: 'Ascendant 2' },
      ],
    }).rank
  ).toBe('Ascendant 2')
})
