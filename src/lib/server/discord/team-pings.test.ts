import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  match: {} as Record<string, unknown>,
  members: {} as Record<string, string[]>,
  sent: [] as Array<{ url: string; body: Record<string, unknown> }>,
}))

vi.mock('#lib/server/env.ts', () => ({
  env: { DISCORD_WEBHOOK_SCHEDULING: 'https://discord.com/api/webhooks/1/abc' },
}))
// Answers what a ping reads: the match, its rosters and their Discord ids.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from(table: string) {
      let ids: string[] = []
      const result = () => {
        if (table === 'matches') return h.match
        if (table === 'team_memberships')
          return ids.flatMap((id) => (h.members[id] ?? []).map((profile_id) => ({ profile_id })))
        if (table === 'profiles') return ids.map((id) => ({ discord_id: id }))
        return []
      }
      const q: Record<string, unknown> = {
        in: (_column: string, values: string[]) => ((ids = values), q),
        maybeSingle: async () => ({ data: result(), error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: result(), error: null }),
      }
      for (const method of ['select', 'eq', 'is', 'not']) q[method] = () => q
      return q
    },
  },
}))

import { pingMatchTeams, postMatchReminder } from './announce'
import { setPostStore } from './posts'
import { matchPingMessage, teamMention } from './team-pings'

const SEN_ROLE = '111111111111111111'
const C9_ROLE = '222222222222222222'
const START = '2099-01-03T02:00:00Z'
const team = (id: string, name: string, role: string | null) => ({
  id,
  name,
  tag: null,
  discord_role_id: role,
})

beforeEach(() => {
  h.sent = []
  h.members = { sen: ['1001', '1002'], c9: ['2001'] }
  h.match = {
    id: 'm1',
    status: 'scheduled',
    approval_status: 'approved',
    scheduled_at: START,
    team_a_id: 'sen',
    team_b_id: 'c9',
    season: { id: 's5', name: 'Season 5', is_active: true },
    team_a: team('sen', 'Sentinels', SEN_ROLE),
    team_b: team('c9', 'Cloud9', C9_ROLE),
  }
  setPostStore({
    get: async (key) =>
      key.kind === 'match_thread' ? { messageId: 't1', threadId: 't1', updatedAt: START } : null,
    claim: async () => true,
    save: async () => {},
    remove: async () => {},
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      h.sent.push({ url, body: JSON.parse(init.body) })
      return Response.json({ id: 'sent' })
    })
  )
})

afterEach(() => {
  setPostStore()
  vi.unstubAllGlobals()
})

it('names a team in bold until its role is set', () => {
  expect(teamMention(team('sen', 'Sen_tinels', null))).toBe('**Sen\\_tinels**')
  expect(teamMention(team('sen', 'Sentinels', 'typo'))).toBe('**Sentinels**')
  expect(teamMention(team('sen', 'Sentinels', SEN_ROLE))).toBe(`<@&${SEN_ROLE}>`)
  expect(teamMention(null)).toBe('**TBD**')
})

it('links the match and its veto when a match is created', () => {
  const ping = {
    kind: 'created',
    url: 'match-url',
    vetoUrl: 'veto-url',
    scheduledAt: null,
  } as const
  const message = matchPingMessage([team('sen', 'Sentinels', SEN_ROLE), null], ping)
  expect(message?.content).toContain('match-url')
  expect(message?.content).toContain('veto-url')
  expect(message?.content).toContain('No time yet')
})

it('pings both roles in the match thread with a new message', async () => {
  await pingMatchTeams('m1', { kind: 'scheduled', scheduledAt: START })

  expect(h.sent).toHaveLength(1)
  expect(h.sent[0].url).toContain('thread_id=t1')
  expect(h.sent[0].body.content).toMatch(
    new RegExp(`^<@&${SEN_ROLE}> <@&${C9_ROLE}>, your match is set for <t:`)
  )
  expect(h.sent[0].body.allowed_mentions).toEqual({ parse: [], roles: [SEN_ROLE, C9_ROLE] })
})

it('sends nothing while neither team has a role, or for a time that has passed', async () => {
  await pingMatchTeams('m1', { kind: 'scheduled', scheduledAt: '2020-01-01T00:00:00Z' })
  h.match.team_a = team('sen', 'Sentinels', null)
  h.match.team_b = team('c9', 'Cloud9', null)
  await pingMatchTeams('m1', { kind: 'cancelled' })

  expect(h.sent).toEqual([])
})

it('reminds a team by its role, and by its players until it has one', async () => {
  h.match.team_b = team('c9', 'Cloud9', null)
  await postMatchReminder('m1')

  expect(h.sent[0].body.content).toBe(`<@&${SEN_ROLE}>\n<@2001>`)
  expect(h.sent[0].body.allowed_mentions).toEqual({
    parse: [],
    roles: [SEN_ROLE],
    users: ['2001'],
  })
})
