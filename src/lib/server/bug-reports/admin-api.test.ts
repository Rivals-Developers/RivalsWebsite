import { beforeEach, expect, it, vi } from 'vitest'
import { GET, PATCH } from '../../../routes/api/admin/bug-reports/+server'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  requireAdmin: vi.fn(),
  createNotification: vi.fn(),
}))

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: { from: mocks.from } }))
vi.mock('#lib/server/auth/profile.ts', () => ({ requireAdmin: mocks.requireAdmin }))
vi.mock('#lib/server/notifications/index.ts', () => ({
  createNotification: mocks.createNotification,
}))
vi.mock('#lib/server/comments/index.ts', () => ({ authorLabel: () => 'Reporter' }))

function tableQuery(result: { data: unknown; error?: unknown }) {
  const q: Record<string, unknown> = { data: result.data, error: result.error ?? null }
  for (const method of ['select', 'order', 'limit', 'eq', 'in', 'update']) q[method] = () => q
  q.maybeSingle = () => ({ data: result.data, error: result.error ?? null })
  return q
}

beforeEach(() => {
  mocks.from.mockReset()
  mocks.requireAdmin.mockReset()
  mocks.requireAdmin.mockResolvedValue({ id: 'admin' })
  mocks.createNotification.mockReset()
})

it('re-checks stored bug page paths when listing reports', async () => {
  const rows = [
    {
      id: 'bad',
      reporter_profile_id: 'p1',
      page_path: '//evil.com',
      description: 'broke',
      status: 'pending',
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'good',
      reporter_profile_id: 'p2',
      page_path: '/matches/1?tab=a',
      description: 'broke',
      status: 'pending',
      created_at: '2026-01-01T00:00:00Z',
    },
  ]
  mocks.from.mockImplementation((table: string) => {
    if (table === 'bug_reports') return tableQuery({ data: rows })
    if (table === 'profiles') return tableQuery({ data: [] })
    throw new Error(`unexpected table ${table}`)
  })

  const response = await GET({
    locals: { user: { sub: 'admin' } },
    url: new URL('http://site.test/api/admin/bug-reports'),
  } as never)

  const body = (await response.json()) as { reports: { page_path: string | null }[] }
  expect(body.reports.map((report) => report.page_path)).toEqual([null, '/matches/1?tab=a'])
})

it('drops an off-site stored path from the reporter notification link', async () => {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'bug_reports')
      return tableQuery({
        data: {
          id: 'bad',
          reporter_profile_id: 'p1',
          page_path: '/\\evil.com',
        },
      })
    throw new Error(`unexpected table ${table}`)
  })

  await PATCH({
    locals: { user: { sub: 'admin' } },
    request: new Request('http://site.test/api/admin/bug-reports', {
      method: 'PATCH',
      body: JSON.stringify({ action: 'resolve', reportId: 'bad' }),
    }),
  } as never)

  expect(mocks.createNotification).toHaveBeenCalledWith(expect.objectContaining({ link: null }))
})
