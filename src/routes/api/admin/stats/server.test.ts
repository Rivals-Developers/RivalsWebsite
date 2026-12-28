import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  result: { data: null as unknown, error: null as { message: string } | null },
  logAdminAction: vi.fn(),
}))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: async () => ({ id: 'admin' }) }))
vi.mock('#lib/server/audit/admin-actions.ts', () => ({ logAdminAction: h.logAdminAction }))
// Reads only: a write that bypasses the database functions fails the test.
vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () =>
        table === 'player_directory'
          ? Promise.resolve({
              data: [{ id: 'p1', display_name: 'Ana', riot_ids: ['Ana#NA1'] }],
              error: null,
            })
          : {
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: BATCH, display_name: 'Week 1', row_count: 2 },
                  error: null,
                }),
              }),
            },
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      h.calls.push({ fn, args })
      return h.result
    },
  },
}))

import { POST } from './+server'
import { DELETE, PATCH } from './batches/[id]/+server'

const BATCH = '7b292e04-6d76-4663-b651-6e734c093e4e'

beforeEach(() => {
  h.calls = []
  h.result = { data: null, error: null }
  h.logAdminAction.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('uploading a stats file', () => {
  const upload = () =>
    POST({
      locals: {} as App.Locals,
      request: new Request('https://rivals.test', {
        method: 'POST',
        body: JSON.stringify({
          displayName: 'Week 1',
          rows: [
            { player_name: 'ana#na1', kills: 20 },
            { player_name: 'Nobody', kills: 3 },
          ],
        }),
      }),
    })

  it('saves the batch, rows and unmatched players in one call', async () => {
    const body = await (await upload()).json()
    expect(body).toMatchObject({ imported: 2, matched: 1, unmatched: 1 })
    expect(h.calls).toEqual([
      {
        fn: 'import_stat_batch',
        args: {
          p_batch: expect.objectContaining({
            id: body.batch_id,
            display_name: 'Week 1',
            accepted_count: 1,
            rejected_count: 1,
          }),
          p_rows: [
            expect.objectContaining({ profile_id: 'p1', import_batch_id: body.batch_id }),
            expect.objectContaining({ profile_id: null, import_batch_id: body.batch_id }),
          ],
          p_errors: [expect.objectContaining({ row_number: 3, error_code: 'unmatched_player' })],
        },
      },
    ])
  })

  it('reports a failed save', async () => {
    h.result.error = { message: 'bad row' }
    await expect(upload()).rejects.toMatchObject({ status: 500 })
  })
})

describe('ordering a batch', () => {
  it.each(['0', '-1', '1.5', 'two'])('refuses position %s', async (sortOrder) => {
    const save = async () =>
      PATCH({
        locals: {},
        params: { id: BATCH },
        request: new Request('https://rivals.test', {
          method: 'PATCH',
          body: JSON.stringify({ sortOrder }),
        }),
      } as unknown as Parameters<typeof PATCH>[0])
    await expect(save()).rejects.toMatchObject({ status: 400 })
  })
})

describe('deleting a batch', () => {
  const remove = async () =>
    DELETE({ locals: {}, params: { id: BATCH } } as unknown as Parameters<typeof DELETE>[0])

  it('deletes it in one call and logs it', async () => {
    h.result.data = true
    expect((await remove()).status).toBe(200)
    expect(h.calls).toEqual([{ fn: 'delete_stat_batch', args: { p_batch_id: BATCH } }])
    expect(h.logAdminAction).toHaveBeenCalledOnce()
  })

  it.each([
    ['fails', { data: null, error: { message: 'offline' } }, 500],
    ['finds it already gone', { data: false, error: null }, 404],
  ])('logs nothing when the delete %s', async (_name, result, status) => {
    h.result = result
    await expect(remove()).rejects.toMatchObject({ status })
    expect(h.logAdminAction).not.toHaveBeenCalled()
  })
})
