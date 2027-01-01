import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  dryRun: false,
  config: { token: 't', guildId: '100000' } as object | null,
  api: {
    listRoles: vi.fn(),
    getGuildMember: vi.fn(),
    addMemberRole: vi.fn(),
    removeMemberRole: vi.fn(),
  },
}))
vi.mock('#lib/supabase/admin.ts', () => import('#lib/server/players/fake-supabase.ts'))
vi.mock('#lib/server/discord/config.ts', () => ({ isDryRun: () => h.dryRun }))
vi.mock('#lib/server/discord/embeds.ts', () => ({ escapeMarkdown: (s: string) => s }))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  ...h.api,
  discordConfig: () => h.config,
  getBotUserId: async () => 'bot',
  DiscordApiError: class extends Error {
    constructor(readonly status: number) {
      super(`Discord ${status}`)
    }
  },
}))

import { DiscordApiError } from '#lib/server/discord-events/api.ts'
import { failWrites, resetFakeDb, rowsOf, type Row } from '#lib/server/players/fake-supabase.ts'
import { approveRemovals, roleSyncOverview, runRoleSync, setRoleSyncEnabled } from './sync'

const EMBER = '200001'
const TIDE = '200002'
const discordId = (n: number) => String(300000 + n)
const MANAGE_ROLES = String(1 << 28)

const role = (id: string, name: string, position: number, permissions = '0') => ({
  id,
  name,
  position,
  managed: false,
  permissions,
})
const roles = () => [
  role('100000', '@everyone', 0),
  role(EMBER, 'Ember', 1),
  role(TIDE, 'Tide', 2),
  role('200009', 'Bot', 5, MANAGE_ROLES),
]
/** A role the bot gave, last checked `minutes` ago. */
const given = (n: number, roleId = EMBER, minutes = 1, extra: Row = {}): Row => ({
  discord_id: discordId(n),
  role_id: roleId,
  granted: true,
  error: null,
  checked_at: new Date(Date.now() - minutes * 60_000).toISOString(),
  removal_approved_at: null,
  ...extra,
})

/** Players 1 and 2 are on Ember, 3 is on Tide. */
function seed({ records = [] as Row[], teams = {} as Row, enabled = true } = {}) {
  resetFakeDb({
    discord_role_sync: [{ id: true, enabled }],
    seasons: [
      { id: 's5', is_active: true },
      { id: 's4', is_active: false },
    ],
    teams: [
      { id: 'ember', name: 'Ember', season_id: 's5', discord_role_id: EMBER },
      { id: 'tide', name: 'Tide', season_id: 's5', discord_role_id: TIDE, ...teams },
      { id: 'old', name: 'Old', season_id: 's4', discord_role_id: '200003' },
    ].map((t) => ({ approval_status: 'approved', status: 'active', ...t })),
    profiles: Array.from({ length: 20 }, (_, i) => ({
      id: `p${i + 1}`,
      display_name: `Player ${i + 1}`,
      discord_id: discordId(i + 1),
    })),
    team_memberships: [
      { id: 1, team_id: 'ember', profile_id: 'p1' },
      { id: 2, team_id: 'ember', profile_id: 'p2' },
      { id: 3, team_id: 'tide', profile_id: 'p3' },
      // Past season, and a player who left: neither counts.
      { id: 4, team_id: 'old', profile_id: 'p4' },
      { id: 5, team_id: 'ember', profile_id: 'p5', is_active: false, left_at: '2026-12-01' },
      { id: 6, team_id: 'tide', player_name: 'No Profile' },
    ],
    discord_team_roles: records,
  })
}
const added = () => h.api.addMemberRole.mock.calls.map(([, user, r]) => [user, r])
const removed = () => h.api.removeMemberRole.mock.calls.map(([, user, r]) => [user, r])
const record = (n: number) =>
  rowsOf('discord_team_roles').find((r) => r.discord_id === discordId(n))

beforeEach(() => {
  h.dryRun = false
  h.config = { token: 't', guildId: '100000' }
  h.api.listRoles.mockReset().mockResolvedValue(roles())
  h.api.getGuildMember
    .mockReset()
    .mockImplementation(async (_c, id) => ({ roles: id === 'bot' ? ['200009'] : [EMBER, TIDE] }))
  h.api.addMemberRole.mockReset().mockResolvedValue(undefined)
  h.api.removeMemberRole.mockReset().mockResolvedValue(undefined)
})

it("gives this season's rostered players their role, once", async () => {
  seed()
  expect(await runRoleSync()).toMatchObject({ added: 3, removed: 0, errors: [] })
  expect(added()).toEqual([
    [discordId(1), EMBER],
    [discordId(2), EMBER],
    [discordId(3), TIDE],
  ])
  expect(await runRoleSync()).toMatchObject({ added: 0, removed: 0 })
})

it('swaps the role of a player who changed teams', async () => {
  seed({ records: [given(1), given(2), given(3, EMBER)] })
  await runRoleSync()
  expect(removed()).toEqual([[discordId(3), EMBER]])
  expect(added()).toEqual([[discordId(3), TIDE]])
  expect(record(3)).toMatchObject({ role_id: TIDE, granted: true })
})

it.each([
  ['it is off', () => seed({ enabled: false })],
  ['this is a dry run', () => (seed(), (h.dryRun = true))],
  ['the bot is not set up', () => (seed(), (h.config = null))],
  ['the rosters fail to load', () => (seed(), failWrites('team_memberships', 'select'))],
  ['the roles fail to load', () => (seed(), h.api.listRoles.mockRejectedValue(new Error('down')))],
])('changes nothing when %s', async (_when, arrange) => {
  arrange()
  await runRoleSync()
  expect(added()).toEqual([])
  expect(removed()).toEqual([])
})

it('holds a large removal until an admin approves it', async () => {
  const left = Array.from({ length: 11 }, (_, i) => given(i + 6))
  seed({ records: [given(1), given(2), given(3, TIDE), ...left] })
  expect(await runRoleSync()).toMatchObject({ removed: 0, held: 11 })
  expect(removed()).toEqual([])

  const held = (await roleSyncOverview()).removals.filter((r) => r.held)
  expect(held).toHaveLength(11)
  // A rostered player in the request is not approved.
  expect(await approveRemovals([...held, { discordId: discordId(1), roleId: EMBER }])).toBe(11)
  expect(await runRoleSync()).toMatchObject({ removed: 11, held: 0 })
  expect(record(1)).toMatchObject({ granted: true, removal_approved_at: null })
})

it('drops an approval once the player is back on the team', async () => {
  const at = new Date().toISOString()
  seed({ records: [given(1, EMBER, 1, { removal_approved_at: at })] })
  await runRoleSync()
  expect(removed()).toEqual([])
  expect(record(1)).toMatchObject({ removal_approved_at: null })
})

it('notes a player outside the server and tries again after 15 minutes', async () => {
  seed({ records: [given(1), given(2)] })
  h.api.addMemberRole.mockRejectedValue(new DiscordApiError(404, ''))
  expect(await runRoleSync()).toMatchObject({ added: 0, errors: [] })
  expect(record(3)).toMatchObject({ granted: false, error: 'Not in the Discord server.' })
  await runRoleSync()
  expect(h.api.addMemberRole).toHaveBeenCalledTimes(1)

  seed({ records: [given(1), given(2), given(3, TIDE, 15, { granted: false, error: 'x' })] })
  h.api.addMemberRole.mockResolvedValue(undefined)
  expect(await runRoleSync()).toMatchObject({ added: 1 })
  expect(record(3)).toMatchObject({ granted: true, error: null })
})

it('stops at a rate limit without marking anyone as failed', async () => {
  seed()
  h.api.addMemberRole.mockRejectedValue(new DiscordApiError(429, ''))
  await runRoleSync()
  expect(h.api.addMemberRole).toHaveBeenCalledTimes(1)
  expect(rowsOf('discord_team_roles')).toEqual([])
})

it('gives a role back when it went missing, after an hour', async () => {
  seed({ records: [given(1, EMBER, 60), given(2, EMBER, 59), given(3, TIDE)] })
  h.api.getGuildMember.mockImplementation(async (_c, id) => ({
    roles: id === 'bot' ? ['200009'] : [],
  }))
  await runRoleSync()
  expect(added()).toEqual([[discordId(1), EMBER]])
})

it.each([
  ['has staff permissions', role(TIDE, 'Tide', 2, String(1 << 3)), 'staff permissions'],
  ["is above the bot's", role(TIDE, 'Tide', 5), "Move the bot's role above Tide"],
  ['does not exist', null, 'No role'],
])('never gives a role that %s, and takes none away for it', async (_what, tide, problem) => {
  seed({ records: [given(1), given(2)] })
  h.api.listRoles.mockResolvedValue([
    ...roles().filter((r) => r.id !== TIDE),
    ...(tide ? [tide] : []),
  ])
  await runRoleSync()
  expect(added()).toEqual([])
  expect(removed()).toEqual([])
  const overview = await roleSyncOverview()
  expect(overview.teams.find((t) => t.id === 'tide')?.problem).toContain(problem)
})

it('gives neither team a role they share by mistake', async () => {
  seed({ teams: { discord_role_id: EMBER } })
  await runRoleSync()
  expect(added()).toEqual([])
})

it('asks for Manage Roles when the bot lacks it', async () => {
  seed()
  h.api.listRoles.mockResolvedValue(roles().map((r) => ({ ...r, permissions: '0' })))
  expect((await runRoleSync()).errors).toEqual([expect.stringContaining('Manage Roles')])
  expect(added()).toEqual([])
})

it('shows admins who will get a role and who cannot', async () => {
  seed({ enabled: false })
  const { enabled, teams } = await roleSyncOverview()
  expect(enabled).toBe(false)
  expect(teams.map((t) => t.members.map((m) => m.state))).toEqual([
    ['pending', 'pending'],
    ['pending', 'unlinked'],
  ])
  expect(rowsOf('discord_team_roles')).toEqual([])
})

it('turns on without a saved switch', async () => {
  resetFakeDb()
  expect((await roleSyncOverview()).enabled).toBe(false)
  await setRoleSyncEnabled(true, 'admin')
  expect((await roleSyncOverview()).enabled).toBe(true)
})
