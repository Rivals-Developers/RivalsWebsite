import { beforeEach, expect, it, vi } from 'vitest'

const discord = vi.hoisted(() => ({ getUser: vi.fn() }))
vi.mock('#lib/supabase/admin.ts', () => import('./fake-supabase'))
vi.mock('#lib/server/discord-events/api.ts', () => ({
  getUser: discord.getUser,
  DiscordApiError: class extends Error {
    constructor(readonly status: number) {
      super(`Discord ${status}`)
    }
  },
}))

import { DiscordApiError } from '#lib/server/discord-events/api.ts'
import { checkMinute, runNameSync, saveLoginUsername } from './discord-names'
import { failWrites, resetFakeDb, rowsOf } from './fake-supabase'

const config = { token: 't', guildId: 'g' }
/** A Discord id that is checked at this minute of the hour. */
const idAt = (minute: number, n = 0) => String(BigInt(minute + 60 * (n + 1)) << 22n)
const at = (minute: number) => new Date(Date.UTC(2026, 11, 27, 12, minute))

const profile = (id: string, discord_id: string | null, discord_username: string | null) => ({
  id,
  discord_id,
  discord_username,
})
const signup = (id: string, discord_handle: string, updated_at: string) => ({
  id,
  profile_id: 'p1',
  discord_handle,
  updated_at,
})
const username = (id: string) => rowsOf('profiles').find((p) => p.id === id)?.discord_username
const handles = () => rowsOf('player_signups').map((s) => s.discord_handle)

beforeEach(() => {
  discord.getUser.mockReset().mockResolvedValue({ id: 'x', username: 'new_name' })
})

it('picks up a rename on Discord, on the profile and the signups that showed the old name', async () => {
  resetFakeDb({
    profiles: [profile('p1', idAt(5), 'old_name')],
    player_signups: [
      signup('s1', 'someone_else', '2026-08-01'),
      signup('s2', 'Old_Name', '2026-12-01'),
    ],
  })
  expect(await runNameSync(config, at(5))).toEqual({
    configured: true,
    checked: 1,
    renamed: 1,
    errors: [],
  })
  expect(username('p1')).toBe('new_name')
  expect(handles()).toEqual(['someone_else', 'new_name'])
})

it('leaves signups alone when the latest shows a handle the player chose', async () => {
  resetFakeDb({
    profiles: [profile('p1', idAt(5), 'old_name')],
    player_signups: [signup('s1', 'old_name', '2026-08-01'), signup('s2', 'main', '2026-12-01')],
  })
  await runNameSync(config, at(5))
  expect(username('p1')).toBe('new_name')
  expect(handles()).toEqual(['old_name', 'main'])
})

it("only checks this minute's players", async () => {
  resetFakeDb({
    profiles: [profile('p1', idAt(5), 'a'), profile('p2', idAt(6), 'b'), profile('p3', null, null)],
  })
  await runNameSync(config, at(6))
  expect(discord.getUser).toHaveBeenCalledExactlyOnceWith(config, idAt(6))
  expect(checkMinute('not-an-id')).toBe(-1)
})

it('keeps the name of a deleted account', async () => {
  resetFakeDb({ profiles: [profile('p1', idAt(5), 'old_name')] })
  discord.getUser.mockResolvedValue(null)
  expect(await runNameSync(config, at(5))).toMatchObject({ checked: 1, renamed: 0, errors: [] })
  expect(username('p1')).toBe('old_name')
})

it('carries on after one lookup fails, but stops when rate limited', async () => {
  resetFakeDb({
    profiles: [0, 1, 2].map((n) => profile(`p${n}`, idAt(5, n), 'old_name')),
  })
  discord.getUser
    .mockRejectedValueOnce(new DiscordApiError(500, ''))
    .mockRejectedValueOnce(new DiscordApiError(429, ''))
  const report = await runNameSync(config, at(5))
  expect(discord.getUser).toHaveBeenCalledTimes(2)
  expect(report.errors).toHaveLength(2)
})

it('keeps the old profile name when the signups fail, so the next check retries', async () => {
  resetFakeDb({
    profiles: [profile('p1', idAt(5), 'old_name')],
    player_signups: [signup('s1', 'old_name', '2026-12-01')],
  })
  failWrites('player_signups', 'update')
  expect((await runNameSync(config, at(5))).errors).toHaveLength(1)
  expect(username('p1')).toBe('old_name')
})

it('does nothing without a bot', async () => {
  expect(await runNameSync(null)).toMatchObject({ configured: false, checked: 0 })
  expect(discord.getUser).not.toHaveBeenCalled()
})

it('saves the name from a login, signups included', async () => {
  resetFakeDb({
    profiles: [profile('p1', idAt(5), 'old_name')],
    player_signups: [signup('s1', 'old_name', '2026-12-01')],
  })
  await saveLoginUsername('p1', 'new_name')
  expect(username('p1')).toBe('new_name')
  expect(handles()).toEqual(['new_name'])
})
