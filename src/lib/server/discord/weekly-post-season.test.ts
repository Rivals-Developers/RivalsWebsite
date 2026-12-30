import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { buildStageBrackets } from '#lib/seasons/stage-brackets.ts'
import type { PostRow } from './posts'
import type { WebhookPayload } from './webhook'

const mocks = vi.hoisted(() => ({
  standings: {} as Record<string, unknown>,
  pickem: null as unknown,
  sent: [] as unknown[],
}))

vi.mock('#lib/supabase/admin.ts', () => {
  const query: Record<string, unknown> = {
    maybeSingle: async () => ({ data: mocks.pickem }),
  }
  query.select = query.eq = () => query
  return { supabaseAdmin: { from: () => query } }
})
vi.mock('#lib/server/leaderboard/standings.ts', () => ({
  loadStandings: async () => mocks.standings,
  saveAnnouncedOrder: vi.fn(),
}))
vi.mock('#lib/server/leaderboard/weekly-performers.ts', () => ({
  loadLeagueWeekPerformers: async () => ({
    players: [
      { name: 'Ace', team: null, mapName: 'Bind', acs: 300, kills: 25, deaths: 9, assists: 2 },
    ],
  }),
}))
vi.mock('./config', async (original) => ({
  ...(await original<typeof import('./config')>()),
  siteUrl: () => 'https://rivals.test',
  webhookUrlFor: () => 'https://discord.test/hook',
  webhookOptions: () => ({}),
  announcementsPingRoleId: () => '42',
}))
vi.mock('./webhook', async (original) => ({
  ...(await original<typeof import('./webhook')>()),
  executeWebhook: async (_url: string, body: unknown) => {
    mocks.sent.push(body)
    return 'message-1'
  },
}))

import { postWeeklyPostSeason } from './announce'
import { setPostStore } from './posts'

const NOW = Date.parse('2027-03-08T15:00:00Z')
const at = (days: number) => new Date(NOW + days * 24 * 60 * 60 * 1000).toISOString()

const lcq = (number: number, teamAId: string, teamBId: string, days: number) => ({
  id: `m-${number}-${days}`,
  designation: days < 0 ? `LCQ Quarterfinal ${number}` : `LCQ Semifinal ${number}`,
  status: days < 0 ? 'completed' : 'scheduled',
  teamAId,
  teamBId,
  scoreA: days < 0 ? 1 : 0,
  scoreB: days < 0 ? 2 : 0,
  winnerId: days < 0 ? teamBId : null,
  at: at(days),
  forfeit: false,
  roundsA: null,
  roundsB: null,
})

beforeEach(() => {
  mocks.sent = []
  mocks.pickem = { config: { rolling: { sisters: [] } }, season: { code: 's5' } }
  mocks.standings = {
    season: { id: 'season', name: 'Season 5' },
    rows: ['a', 'b', 'c', 'd'].map((id) => ({ id, name: `Team_${id}`, tag: null })),
    stageBrackets: buildStageBrackets(
      [lcq(1, 'a', 'b', -3), lcq(2, 'c', 'd', -2), lcq(1, 'b', 'd', 2)],
      { teamCount: 16 }
    ),
    bracket: null,
  }
  const rows = new Map<string, PostRow>()
  const row = (messageId: string | null) => ({ messageId, threadId: null, updatedAt: at(0) })
  setPostStore({
    get: async (k) => rows.get(k.subjectId) ?? null,
    claim: async (k) => !rows.has(k.subjectId) && Boolean(rows.set(k.subjectId, row(null))),
    save: async (k, messageId) => void rows.set(k.subjectId, row(messageId)),
    remove: async (k) => void rows.delete(k.subjectId),
  })
})
afterEach(() => setPostStore())

const embed = () => (mocks.sent[0] as WebhookPayload).embeds![0]!

it('posts the week’s stage results, the matches ahead and where to pick them, once', async () => {
  expect(await postWeeklyPostSeason('03/08/2027', { now: NOW })).toBe('posted')
  expect(await postWeeklyPostSeason('03/08/2027', { now: NOW })).toBe('skipped')
  expect(mocks.sent).toHaveLength(1)
  expect((mocks.sent[0] as WebhookPayload).content).toBe('<@&42>')
  expect(embed().title).toBe('Season 5 playoffs')
  expect(embed().description).toBe(
    [
      '2 series played last week.',
      '',
      '**[LCQ](https://rivals.test/leaderboard?stage=lcq)**',
      'Quarterfinals · Team\\_a 1 – **2 Team\\_b**',
      'Quarterfinals · Team\\_c 1 – **2 Team\\_d**',
      '',
      '**This week**',
      `LCQ Semifinals · Team\\_b vs Team\\_d · <t:${Date.parse(at(2)) / 1000}:f>`,
      '[Pick the winners](https://rivals.test/pickems/s5?view=lcq) before they start.',
      '',
      'Brackets: https://rivals.test/leaderboard',
    ].join('\n')
  )
  expect(embed().fields?.[0]?.value).toContain('Ace · 300 ACS')
})

it('does not ping or repeat the top performers next to a standings post', async () => {
  await postWeeklyPostSeason('03/08/2027', { withStandings: true, now: NOW })
  expect((mocks.sent[0] as WebhookPayload).content).toBeUndefined()
  expect(embed().fields).toBeUndefined()
})

it('leaves the pick link out while no pick’em takes the matches', async () => {
  mocks.pickem = null
  await postWeeklyPostSeason('03/08/2027', { now: NOW })
  expect(embed().description).not.toContain('Pick the winners')
})

it('stays quiet in a week with no post-season result', async () => {
  mocks.standings.stageBrackets = []
  expect(await postWeeklyPostSeason('03/08/2027', { now: NOW })).toBe('skipped')
  expect(mocks.sent).toEqual([])
})
