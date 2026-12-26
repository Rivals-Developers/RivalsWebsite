import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => import('#lib/server/players/fake-supabase.ts'))
const h = vi.hoisted(() => ({
  directory: new Map<string, Record<string, unknown>>(),
  teams: new Map<string, string>(),
}))
vi.mock('#lib/server/players/directory.ts', () => ({
  loadPlayerDirectory: async () => h.directory,
}))
vi.mock('#lib/server/scrims/sides.ts', () => ({ leagueTeamsOf: async () => h.teams }))

import { resetFakeDb } from '#lib/server/players/fake-supabase.ts'
import { loadAsked, loadAvailability, loadAvailableSubs, loadUpcomingMatches } from './listings'

const NOW = new Date('2026-12-16T18:00:00.000Z')
const LATER = '2026-12-30T00:00:00.000Z'
const PAST = '2026-12-01T00:00:00.000Z'

const player = (name: string, role = 'user') => ({
  role,
  display_name: name,
  riot_name: name,
  riot_tag: 'NA1',
  discord_id: `id-${name}`,
  discord_username: name.toLowerCase(),
})
const listing = (id: string, until = LATER) => ({
  profile_id: id,
  days: [0],
  roles: ['Duelist'],
  earliest_start: 19,
  latest_start: null,
  available_until: until,
})
const signup = (id: string, season: string, rank: string, extra = {}) => ({
  profile_id: id,
  season_id: season,
  status: 'approved',
  current_rank: rank,
  peak_rank: rank,
  computed_value: 50,
  manual_adjustment: 0,
  manual_value_override: null,
  created_at: season === 's-2' ? '2026-11-01' : '2026-06-01',
  ...extra,
})

function seed(calculatorOpensAt: string | null) {
  resetFakeDb({
    sub_availability: [
      listing('now'),
      listing('old'),
      listing('ran-out', PAST),
      listing('banned'),
      listing('pending'),
    ],
    seasons: [
      {
        id: 's-2',
        code: 'S2',
        name: 'Two',
        is_active: true,
        calculator_opens_at: calculatorOpensAt,
      },
    ],
    player_signups: [
      signup('now', 's-1', 'Gold 1'),
      signup('now', 's-2', 'Diamond 1'),
      signup('old', 's-1', 'Silver 2'),
      signup('pending', 's-2', 'Radiant', { status: 'pending' }),
    ],
    teams: [{ id: 't-1', name: 'Alpha' }],
  })
}

beforeEach(() => {
  h.directory = new Map([
    ['now', player('Now')],
    ['old', player('Old')],
    ['ran-out', player('RanOut')],
    ['banned', player('Banned', 'banned')],
    ['pending', player('Pending')],
  ])
  h.teams = new Map([['now', 't-1']])
})

describe('loadAvailableSubs', () => {
  it('leaves out expired entries and restricted players', async () => {
    seed(PAST)
    const { subs } = await loadAvailableSubs(NOW)
    expect(subs.map((s) => s.profileId).sort()).toEqual(['now', 'old', 'pending'])
  })

  it('uses this season’s approved signup, and marks a rank from an earlier one', async () => {
    seed(PAST)
    const { subs, ratingsReleased } = await loadAvailableSubs(NOW)
    const by = new Map(subs.map((s) => [s.profileId, s]))
    expect(ratingsReleased).toBe(true)
    expect(by.get('now')).toMatchObject({
      rank: 'Diamond 1',
      oldRank: false,
      rating: 50,
      team: { id: 't-1', name: 'Alpha' },
      discord: 'now',
      canMessage: true,
    })
    expect(by.get('old')).toMatchObject({ rank: 'Silver 2', oldRank: true, rating: null })
    // A signup nobody approved is private.
    expect(by.get('pending')).toMatchObject({ rank: null, rating: null })
  })

  it.each([null, LATER])('hides every rating before release (%s)', async (opensAt) => {
    seed(opensAt)
    const { subs, ratingsReleased } = await loadAvailableSubs(NOW)
    expect(ratingsReleased).toBe(false)
    expect(subs.every((s) => s.rating === null)).toBe(true)
  })
})

it('loadAvailability treats an expired entry as not available', async () => {
  seed(null)
  expect(await loadAvailability('now', NOW)).toEqual({
    days: [0],
    roles: ['Duelist'],
    earliestStart: 19,
    latestStart: null,
    availableUntil: LATER,
  })
  expect(await loadAvailability('ran-out', NOW)).toBeNull()
})

it('loadUpcomingMatches lists only the team’s approved matches still to come', async () => {
  const match = (id: string, extra = {}) => ({
    id,
    team_a_id: 't-1',
    team_b_id: 't-2',
    approval_status: 'approved',
    status: 'scheduled',
    scheduled_at: '2026-12-20T02:00:00.000Z',
    ...extra,
  })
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
  expect(matches.map((m) => [m.id, m.opponent])).toEqual([
    ['home', 'Bravo'],
    ['away', 'Bravo'],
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
