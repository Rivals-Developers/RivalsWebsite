import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  steps: [] as string[],
  kind: 'initial',
  queued: new Map<string, string>(),
}))

vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: async () => ({ id: 'admin' }) }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: async () => {} }))
vi.mock('#lib/server/discord/team-roster.ts', () => ({
  RosterPublishError: class extends Error {},
  publishRoster: async () => {
    state.steps.push('publish')
    return { kind: state.kind, changes: [], creationPosted: true }
  },
}))
vi.mock('#lib/server/teams/queued.ts', () => ({
  loadQueuedTeams: async () => state.queued,
  forgetQueuedTeams: () => state.steps.push('forget'),
}))
vi.mock('#lib/server/leaderboard/computed.ts', () => ({
  addAnnouncedTeamToStandings: async (season: string) => state.steps.push(`standings ${season}`),
}))

import { POST } from './+server'

const publish = () =>
  POST({
    locals: { user: {} },
    params: { id: 't1' },
    request: new Request('http://x', { method: 'POST', body: '{"action":"publish"}' }),
  } as unknown as Parameters<typeof POST>[0])

beforeEach(() => {
  state.steps = []
  state.kind = 'initial'
  state.queued = new Map([['t1', 's5']])
})

it('shows a queued team once announced, then adds it to the standings', async () => {
  await publish()
  expect(state.steps).toEqual(['publish', 'forget', 'standings s5'])
})

it('leaves the standings alone before the season starts', async () => {
  state.queued = new Map()
  await publish()
  expect(state.steps).toEqual(['publish', 'forget'])
})

it('changes nothing public for a later roster update', async () => {
  state.kind = 'update'
  state.queued = new Map()
  await publish()
  expect(state.steps).toEqual(['publish'])
})
