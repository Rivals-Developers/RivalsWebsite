import { expect, it, vi } from 'vitest'
import { sendTestPreview } from './test-preview'

const bot = vi.hoisted(() => ({
  createPrivateThread: vi.fn(async () => ({ id: 'private' })),
  addThreadMember: vi.fn(),
  sendMessage: vi.fn(async () => ({ id: 'prompt' })),
  updateThread: vi.fn(),
}))
vi.mock('#lib/server/discord-events/api.ts', () => bot)
vi.mock('$env/dynamic/private', () => ({
  env: {
    LOCAL_SCRIM_TEST_TOKEN: 'test',
    LOCAL_SCRIM_TEST_GUILD: 'guild',
    LOCAL_SCRIM_TEST_CHANNEL: 'scrims',
  },
}))
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const query = {
        select: () => query,
        update: () => query,
        eq: () => query,
        is: () => query,
        single: async () => ({
          data: table === 'profiles' ? { discord_id: 'tester' } : { id: 'offer' },
        }),
      }
      return query
    },
  },
}))
it('keeps solo offers out of the public channel and only invites the tester', async () => {
  await sendTestPreview('offer', 'profile', new Date('2099-01-01'), 2)
  expect(bot.createPrivateThread).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    'scrims',
    'Scrim Finder · Solo test'
  )
  expect(bot.addThreadMember).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    'private',
    'tester'
  )
  expect(bot.sendMessage).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    'private',
    expect.objectContaining({ allowed_mentions: { parse: [] } })
  )
})
