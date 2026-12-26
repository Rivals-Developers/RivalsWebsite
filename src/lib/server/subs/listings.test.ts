import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => import('#lib/server/players/fake-supabase.ts'))
const h = vi.hoisted(() => ({
  facts: new Map<string, Record<string, unknown>>(),
  teams: new Map<string, string>(),
}))
vi.mock('#lib/server/subs/players.ts', () => ({ loadPlayerFacts: async () => h.facts }))
vi.mock('#lib/server/scrims/sides.ts', () => ({ leagueTeamsOf: async () => h.teams }))

import { resetFakeDb } from '#lib/server/players/fake-supabase.ts'
import {
  loadAsked,
  loadAvailability,
  loadAvailableSubs,
  loadTeamMatches,
  loadUpcomingMatches,
} from './listings'

const NOW = new Date('2026-12-16T18:00:00.000Z')
const LATER = '2026-12-30T00:00:00.000Z'
const PAST = '2026-12-01T00:00:00.000Z'

const RULES = { season: null, limits: null }

const player = (name: string, rank: string, role = 'user') => ({
  name,
  rank,
  login: { role, discord_id: `id-${name}`, discord_username: name.toLowerCase() },
})
const listing = (id: string, until = LATER) => ({
  profile_id: id,
  days: [0],
  roles: ['Duelist'],
  earliest_start: 19,
  latest_start: null,
  available_until: until,
})
function seed(extra = {}) {
  resetFakeDb({
    sub_availability: [
      listing('low'),
      listing('high'),
      listing('ran-out', PAST),
      listing('banned'),
    ],
    teams: [
      { id: 't-1', name: 'Alpha' },
      { id: 't-2', name: 'Bravo' },
    ],
    ...extra,
  })
}

beforeEach(() => {
  h.facts = new Map([
    ['low', player('Low', 'Gold 1')],
    ['high', player('High', 'Diamond 1')],
    ['ran-out', player('RanOut', 'Gold 1')],
    ['banned', player('Banned', 'Gold 1', 'banned')],
  ])
  h.teams = new Map([['high', 't-1']])
})

const match = (id: string, extra = {}) => ({
  id,
  team_a_id: 't-1',
  team_b_id: 't-2',
  best_of: 3,
  approval_status: 'approved',
  status: 'scheduled',
  scheduled_at: '2026-12-20T02:00:00.000Z',
  ...extra,
})

describe('loadAvailableSubs', () => {
  it('leaves out expired entries and restricted players, best rank first', async () => {
    seed({ matches: [match('own')] })
    const subs = await loadAvailableSubs(NOW, RULES)
    expect(subs.map((s) => s.name)).toEqual(['High', 'Low'])
    expect(subs[0]).toMatchObject({
      team: { id: 't-1', name: 'Alpha' },
      teamMatches: [{ scheduledAt: '2026-12-20T02:00:00.000Z', bestOf: 3, opponent: 'Bravo' }],
      discord: 'high',
      canMessage: true,
    })
    expect(subs[1]).toMatchObject({ team: null, teamMatches: [] })
    // The rest of the login stays on the server.
    expect(subs[0]).not.toHaveProperty('login')
  })
})

it('loadTeamMatches keeps matches still to come or possibly still going', async () => {
  seed({
    matches: [
      match('next'),
      match('live', { status: 'live', scheduled_at: '2026-12-16T14:00:00.000Z' }),
      match('long over', { scheduled_at: '2026-12-16T12:00:00.000Z' }),
      match('done', { status: 'completed' }),
      match('unapproved', { approval_status: 'pending' }),
      match('others', { team_a_id: 't-3' }),
    ],
  })
  const teams = await loadTeamMatches(['t-1'], NOW)
  expect(teams.get('t-1')!.map((m) => m.scheduledAt)).toEqual([
    '2026-12-16T14:00:00.000Z',
    '2026-12-20T02:00:00.000Z',
  ])
})

it('loadAvailability treats an expired entry as not available', async () => {
  seed()
  expect(await loadAvailability('low', NOW)).toEqual({
    days: [0],
    roles: ['Duelist'],
    earliestStart: 19,
    latestStart: null,
    availableUntil: LATER,
  })
  expect(await loadAvailability('ran-out', NOW)).toBeNull()
})

it('loadUpcomingMatches lists only the team’s approved matches still to come', async () => {
  resetFakeDb({
    teams: [{ id: 't-2', name: 'Bravo' }],
    matches: [
      match('away', {
        team_a_id: 't-2',
        team_b_id: 't-1',
        scheduled_at: '2026-12-27T02:00:00.000Z',
      }),
      match('home'),
      match('started', { scheduled_at: PAST }),
      match('unapproved', { approval_status: 'pending' }),
      match('others', { team_a_id: 't-3' }),
      match('untimed', { scheduled_at: null }),
    ],
  })
  const matches = await loadUpcomingMatches('t-1', NOW)
  expect(matches.map((m) => [m.id, m.opponent, m.bestOf])).toEqual([
    ['home', 'Bravo', 3],
    ['away', 'Bravo', 3],
  ])
})

describe('loadAsked', () => {
  const post = (subject: string, extra = {}) => ({
    kind: 'sub_request_dm',
    subject_id: subject,
    channel: 'dm',
    message_id: 'sent',
    ...extra,
  })

  it('finds the players this team was able to ask about these matches', async () => {
    resetFakeDb({
      discord_posts: [
        post('m-1:team-a:p-1'),
        post('m-2:team-a:p-2'),
        post('m-1:team-b:p-3'),
        post('m-9:team-a:p-4'),
        post('m-1:team-a:p-5', { message_id: null }),
        post('m-1:team-a:p-6', { kind: 'other' }),
      ],
    })
    expect(await loadAsked('team-a', ['m-1', 'm-2'])).toEqual(['m-1:p-1', 'm-2:p-2'])
    expect(await loadAsked('team-a', [])).toEqual([])
  })
})
