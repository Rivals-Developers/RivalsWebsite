import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => import('#lib/server/players/fake-supabase.ts'))
const h = vi.hoisted(() => ({
  facts: new Map<string, Record<string, unknown>>(),
  teams: new Map<string, string>(),
}))
vi.mock('#lib/server/subs/players.ts', () => ({ loadPlayerFacts: async () => h.facts }))
vi.mock('#lib/server/scrims/sides.ts', () => ({ leagueTeamsOf: async () => h.teams }))

import { resetFakeDb } from '#lib/server/players/fake-supabase.ts'
import { loadAsked, loadAvailability, loadAvailableSubs } from './listings'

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
function seed() {
  resetFakeDb({
    sub_availability: [
      listing('low'),
      listing('high'),
      listing('ran-out', PAST),
      listing('banned'),
    ],
  })
}

beforeEach(() => {
  h.facts = new Map([
    ['low', player('Low', 'Gold 1')],
    ['high', player('High', 'Diamond 1')],
    ['ran-out', player('RanOut', 'Gold 1')],
    ['banned', player('Banned', 'Gold 1', 'banned')],
  ])
  h.teams = new Map()
})

describe('loadAvailableSubs', () => {
  it('leaves out expired entries and restricted players, best rank first', async () => {
    seed()
    const subs = await loadAvailableSubs(NOW, RULES)
    expect(subs.map((s) => s.name)).toEqual(['High', 'Low'])
    expect(subs[0]).toMatchObject({ discord: 'high', canMessage: true })
    // The rest of the login stays on the server.
    expect(subs[0]).not.toHaveProperty('login')
  })

  it('leaves out a player who has signed to a team since', async () => {
    h.teams = new Map([['high', 't-1']])
    seed()
    expect((await loadAvailableSubs(NOW, RULES)).map((s) => s.name)).toEqual(['Low'])
  })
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

describe('loadAsked', () => {
  const post = (subject: string, extra = {}) => ({
    kind: 'sub_signing_dm',
    subject_id: subject,
    channel: 'dm',
    message_id: 'sent',
    ...extra,
  })

  it('finds the players this team was able to ask', async () => {
    resetFakeDb({
      discord_posts: [
        post('team-a:p-1'),
        post('team-a:p-2'),
        post('team-b:p-3'),
        post('team-a:p-4', { message_id: null }),
        // Asked about one match, before subs were signed.
        post('m-1:team-a:p-5', { kind: 'sub_request_dm' }),
      ],
    })
    expect(await loadAsked('team-a')).toEqual(['p-1', 'p-2'])
  })
})
