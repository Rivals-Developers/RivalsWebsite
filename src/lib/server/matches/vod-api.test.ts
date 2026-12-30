import { beforeEach, expect, it, vi } from 'vitest'
import { PATCH } from '../../../routes/api/admin/matches/[id]/+server'

const { from, refreshDerivedDataForMatch, refreshMatchPosts } = vi.hoisted(() => ({
  from: vi.fn(),
  refreshDerivedDataForMatch: vi.fn(),
  refreshMatchPosts: vi.fn(),
}))
vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from } }))
vi.mock('#lib/server/auth/profile.ts', () => ({
  requireAdmin: vi.fn(async () => ({ id: 'admin' })),
}))
vi.mock('#lib/server/matches/refresh-derived.ts', () => ({ refreshDerivedDataForMatch }))
vi.mock('#lib/server/discord/announce.ts', () => ({
  inBackground: (_label: string, task: () => unknown) => task(),
  refreshMatchPosts,
}))
vi.mock('#lib/server/discord-events/sync.ts', () => ({}))
vi.mock('#lib/server/discord-bot/thread-sync.ts', () => ({}))
vi.mock('#lib/server/notifications/events.ts', () => ({}))

const metadata = { map_vetoes: ['Alpha bans Haven'], designation: 'R2' }
const update = vi.fn()
const eq = vi.fn()

/** `saved` is the row the conditional update returns; null means another edit got in first. */
function mockMatch(saved: { id: string } | null) {
  from.mockImplementation(() => {
    let writing = false
    const query = {
      select: () => query,
      eq: (...args: unknown[]) => {
        eq(...args)
        return query
      },
      update: (patch: unknown) => {
        writing = true
        update(patch)
        return query
      },
      maybeSingle: async () => ({
        data: writing ? saved : { metadata, season_id: 'season' },
        error: null,
      }),
    }
    return query
  })
}

const save = (youtubeVodUrl: string) =>
  PATCH({
    locals: { user: {} },
    params: { id: 'match' },
    url: new URL('http://localhost/api/admin/matches/match'),
    request: new Request('http://localhost', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'set_vod', youtubeVodUrl }),
    }),
  } as unknown as Parameters<typeof PATCH>[0])

beforeEach(() => vi.clearAllMocks())

it.each([
  [' https://youtu.be/abc ', 'https://youtu.be/abc'],
  ['', null],
])('saves only the link (%j)', async (input, stored) => {
  mockMatch({ id: 'match' })
  expect((await save(input)).status).toBe(200)

  expect(update).toHaveBeenCalledExactlyOnceWith({
    metadata: { ...metadata, youtube_vod_url: stored },
  })
  expect(eq).toHaveBeenCalledWith('metadata', JSON.stringify(metadata))
  expect(refreshDerivedDataForMatch).not.toHaveBeenCalled()
  expect(refreshMatchPosts).toHaveBeenCalledWith('match')
})

it('reports a conflict when the match changed during the save', async () => {
  mockMatch(null)
  await expect(save('https://youtu.be/abc')).rejects.toMatchObject({ status: 409 })
  expect(refreshMatchPosts).not.toHaveBeenCalled()
})
