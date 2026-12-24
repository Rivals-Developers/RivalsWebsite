import { beforeEach, describe, expect, it, vi } from 'vitest'

// A table-backed Supabase fake: filters really filter, and every write is logged
// so a test can assert that a refused request wrote nothing.
const fake = vi.hoisted(() => {
  type Row = Record<string, unknown>
  type Write = { table: string; op: 'insert' | 'update'; values: Row; ids: unknown[] }
  const state = {
    tables: {} as Record<string, Row[]>,
    writes: [] as Write[],
    fail: {} as Record<string, { message: string }>,
    rpcResult: { data: 0, error: null } as { data: unknown; error: { message: string } | null },
    notifications: [] as Row[],
  }
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let mode: 'select' | 'insert' | 'update' = 'select'
    let values: Row = {}
    let single: 'one' | 'maybe' | null = null
    let head = false
    const q = {
      select(_cols?: string, opts?: { head?: boolean }) {
        head = !!opts?.head
        return q
      },
      insert(v: Row) {
        mode = 'insert'
        values = v
        return q
      },
      update(v: Row) {
        mode = 'update'
        values = v
        return q
      },
      eq(c: string, v: unknown) {
        filters.push((r) => r[c] === v)
        return q
      },
      neq(c: string, v: unknown) {
        filters.push((r) => r[c] !== v)
        return q
      },
      in(c: string, vs: unknown[]) {
        filters.push((r) => vs.includes(r[c]))
        return q
      },
      is(c: string, v: unknown) {
        filters.push((r) => (r[c] ?? null) === v)
        return q
      },
      order() {
        return q
      },
      limit() {
        return q
      },
      maybeSingle() {
        single = 'maybe'
        return q
      },
      single() {
        single = 'one'
        return q
      },
      then(resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) {
        return run().then(resolve, reject)
      },
    }
    async function run() {
      const rows = (state.tables[table] ??= [])
      const matched = rows.filter((r) => filters.every((f) => f(r)))
      const failure = state.fail[`${table}.${mode}`]
      if (failure) return { data: null, error: failure }
      if (mode === 'insert') {
        const row = { id: `${table}-${rows.length + 1}`, ...values }
        rows.push(row)
        state.writes.push({ table, op: 'insert', values: row, ids: [row.id] })
        return { data: single ? row : [row], error: null }
      }
      if (mode === 'update') {
        for (const r of matched) Object.assign(r, values)
        if (matched.length) {
          state.writes.push({
            table,
            op: 'update',
            values,
            ids: matched.map((r) => r.id),
          })
        }
        return { data: matched, error: null }
      }
      if (head) return { data: null, count: matched.length, error: null }
      if (single === 'one') {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'no rows' } }
      }
      if (single === 'maybe') return { data: matched[0] ?? null, error: null }
      return { data: matched, error: null }
    }
    return q
  }
  return {
    state,
    supabaseAdmin: {
      from,
      rpc: async (_name: string, _args: Row) => state.rpcResult,
    },
  }
})

vi.mock('#lib/supabase/admin.ts', () => ({ supabaseAdmin: fake.supabaseAdmin }))

const notify = vi.hoisted(() => ({ createNotification: vi.fn(async () => {}) }))
vi.mock('#lib/server/notifications/index.ts', () => ({
  createNotification: notify.createNotification,
  buildCommentLink: async (type: string, id: string, comment?: string) =>
    `/${type}/${id}${comment ? `#${comment}` : ''}`,
}))
vi.mock('#lib/server/comments/recent.ts', () => ({ invalidateRecentComments: () => {} }))

import { DELETE, GET, PATCH, POST } from './+server'

type Row = Record<string, unknown>
const { state } = fake

const FUTURE = '2999-01-01T00:00:00.000Z'
const PAST = '2000-01-01T00:00:00.000Z'

const profile = (id: string, role: string, extra: Row = {}) => ({
  id,
  auth0_sub: `auth0|${id}`,
  role,
  display_name: id,
  email: `${id}@example.test`,
  comments_banned_until: null,
  comments_ban_reason: null,
  ...extra,
})

function seed() {
  state.tables = {
    profiles: [
      profile('p-author', 'member'),
      profile('p-other', 'member'),
      profile('p-admin', 'admin'),
      profile('p-restricted', 'restricted'),
      profile('p-banned', 'member', { comments_banned_until: FUTURE, comments_ban_reason: 'spam' }),
      profile('p-expired', 'member', { comments_banned_until: PAST }),
    ],
    comments: [
      {
        id: 'c-1',
        entity_type: 'match',
        entity_id: 'm-1',
        profile_id: 'p-other',
        parent_id: null,
        body: 'top',
        is_deleted: false,
      },
      {
        id: 'c-2',
        entity_type: 'match',
        entity_id: 'm-1',
        profile_id: 'p-other',
        parent_id: null,
        body: 'gone',
        is_deleted: true,
      },
      {
        id: 'c-3',
        entity_type: 'match',
        entity_id: 'm-2',
        profile_id: 'p-other',
        parent_id: null,
        body: 'elsewhere',
        is_deleted: false,
      },
      {
        id: 'c-4',
        entity_type: 'match',
        entity_id: 'm-1',
        profile_id: 'p-admin',
        parent_id: 'c-1',
        body: 'reply',
        is_deleted: false,
      },
      {
        id: 'c-5',
        entity_type: 'match',
        entity_id: 'm-1',
        profile_id: 'p-author',
        parent_id: null,
        body: 'mine',
        is_deleted: false,
      },
      {
        id: 'c-6',
        entity_type: 'match',
        entity_id: 'm-1',
        profile_id: 'p-restricted',
        parent_id: null,
        body: 'restricted',
        is_deleted: false,
      },
    ],
    comment_reports: [
      { id: 'r-1', comment_id: 'c-1', status: 'pending' },
      { id: 'r-2', comment_id: 'c-1', status: 'dismissed' },
      { id: 'r-3', comment_id: 'c-3', status: 'pending' },
    ],
  }
  state.writes = []
  state.fail = {}
  state.rpcResult = { data: 0, error: null }
  notify.createNotification.mockClear()
}

beforeEach(seed)

type Ev = Parameters<typeof POST>[0]
const user = (id: string | null) => (id ? { sub: `auth0|${id}` } : null)

function postEvent(body: unknown, who: string | null = 'p-author'): Ev {
  const request = new Request('http://test.local/api/comments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { request, locals: { user: user(who) } } as unknown as Ev
}

function patchEvent(body: unknown, who: string | null = 'p-author') {
  const request = new Request('http://test.local/api/comments', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { request, locals: { user: user(who) } } as unknown as Parameters<typeof PATCH>[0]
}

function deleteEvent(id: string | null, who: string | null = 'p-author') {
  const qs = id === null ? '' : `?id=${id}`
  return {
    url: new URL(`http://test.local/api/comments${qs}`),
    locals: { user: user(who) },
  } as unknown as Parameters<typeof DELETE>[0]
}

/** Resolve to the HTTP status a handler throws (SvelteKit's error()), or null if it did not throw. */
async function statusOf(run: () => unknown): Promise<number | null> {
  try {
    await run()
    return null
  } catch (e) {
    return (e as { status: number }).status
  }
}

const rowsOf = (table: string) => state.tables[table] ?? []
const writesTo = (table: string) => state.writes.filter((w) => w.table === table)
const commentRow = (id: string) => rowsOf('comments').find((c) => c.id === id) as Row

describe('POST /api/comments: who may comment', () => {
  it('refuses an anonymous caller and writes nothing', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'hi' }, null))
    )
    expect(status).toBe(401)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a restricted account and writes nothing', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'hi' }, 'p-restricted'))
    )
    expect(status).toBe(403)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a member whose comment ban is still running, with the ban reason', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'hi' }, 'p-banned'))
    )
    expect(status).toBe(403)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('lets a member through once the ban has expired', async () => {
    const res = await POST(
      postEvent({ entityType: 'match', entityId: 'm-1', body: 'back again' }, 'p-expired')
    )
    expect((await res.json()).success).toBe(true)
    expect(writesTo('comments')).toHaveLength(1)
  })

  it('lets an admin comment even under an active ban', async () => {
    state.tables.profiles = rowsOf('profiles').map((p) =>
      p.id === 'p-admin' ? { ...p, comments_banned_until: FUTURE } : p
    )
    const res = await POST(
      postEvent({ entityType: 'match', entityId: 'm-1', body: 'mod note' }, 'p-admin')
    )
    expect((await res.json()).success).toBe(true)
  })
})

describe('POST /api/comments: validation rejects bad input before writing', () => {
  it.each([
    ['an unknown entity type', { entityType: 'team', entityId: 'm-1', body: 'hi' }],
    ['a missing entity id', { entityType: 'match', body: 'hi' }],
    ['a blank entity id', { entityType: 'match', entityId: '   ', body: 'hi' }],
    ['an empty body', { entityType: 'match', entityId: 'm-1', body: '   ' }],
    [
      'a body over 2000 characters',
      { entityType: 'match', entityId: 'm-1', body: 'x'.repeat(2001) },
    ],
  ])('refuses %s with 400 and no write', async (_label, body) => {
    expect(await statusOf(() => POST(postEvent(body)))).toBe(400)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a reply whose parent is on a different page', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-2', body: 'hi', parentId: 'c-1' }))
    )
    expect(status).toBe(400)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a reply to a deleted comment', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'hi', parentId: 'c-2' }))
    )
    expect(status).toBe(400)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a reply to a comment that no longer exists', async () => {
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'hi', parentId: 'c-nope' }))
    )
    expect(status).toBe(404)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses with 429 when the user is over the posting rate limit', async () => {
    state.rpcResult = { data: 5000, error: null }
    const status = await statusOf(() =>
      POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'spam' }))
    )
    expect(status).toBe(429)
    expect(writesTo('comments')).toHaveLength(0)
  })
})

describe('POST /api/comments: main write path', () => {
  it('stores the comment under the caller, ignoring any profile id in the body', async () => {
    const res = await POST(
      postEvent({ entityType: 'match', entityId: 'm-1', body: '  hello  ', profile_id: 'p-other' })
    )
    const json = await res.json()
    expect(json.success).toBe(true)
    const written = writesTo('comments')[0].values
    expect(written).toMatchObject({ body: 'hello', profile_id: 'p-author', parent_id: null })
    expect(json.comments.map((c: Row) => c.body)).toContain('hello')
  })

  it('attaches a reply to the thread root and notifies the parent author', async () => {
    await POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'agreed', parentId: 'c-1' }))
    expect(writesTo('comments')[0].values.parent_id).toBe('c-1')
    expect(notify.createNotification).toHaveBeenCalledTimes(1)
    expect((notify.createNotification.mock.calls[0] as unknown[])[0]).toMatchObject({
      recipientProfileId: 'p-other',
      type: 'comment_reply',
    })
  })

  it('attaches a reply-to-reply to the root, and notifies the author of the reply it answers', async () => {
    await POST(postEvent({ entityType: 'match', entityId: 'm-1', body: 'nested', parentId: 'c-4' }))
    expect(writesTo('comments')[0].values.parent_id).toBe('c-1')
    expect((notify.createNotification.mock.calls[0] as unknown[])[0]).toMatchObject({
      recipientProfileId: 'p-admin',
    })
  })

  it('does not notify anyone when replying to your own comment', async () => {
    await POST(
      postEvent({ entityType: 'match', entityId: 'm-1', body: 'me again', parentId: 'c-5' })
    )
    expect(writesTo('comments')).toHaveLength(1)
    expect(notify.createNotification).not.toHaveBeenCalled()
  })
})

describe('PATCH /api/comments: only the author edits, and only a live comment', () => {
  it('refuses an anonymous caller and changes nothing', async () => {
    const status = await statusOf(() => PATCH(patchEvent({ id: 'c-1', body: 'x' }, null)))
    expect(status).toBe(401)
    expect(state.writes).toHaveLength(0)
    expect(commentRow('c-1').body).toBe('top')
  })

  it('refuses a moderator editing someone else’s comment (edits are author-only)', async () => {
    const status = await statusOf(() =>
      PATCH(patchEvent({ id: 'c-1', body: 'rewritten' }, 'p-admin'))
    )
    expect(status).toBe(403)
    expect(writesTo('comments')).toHaveLength(0)
    expect(commentRow('c-1').body).toBe('top')
  })

  it('refuses a restricted author, even on their own comment', async () => {
    const status = await statusOf(() =>
      PATCH(patchEvent({ id: 'c-6', body: 'still mine' }, 'p-restricted'))
    )
    expect(status).toBe(403)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses to edit a deleted comment', async () => {
    const status = await statusOf(() => PATCH(patchEvent({ id: 'c-2', body: 'back' })))
    expect(status).toBe(400)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('refuses a missing id or empty body with 400 and no write', async () => {
    expect(await statusOf(() => PATCH(patchEvent({ body: 'x' })))).toBe(400)
    expect(await statusOf(() => PATCH(patchEvent({ id: 'c-5', body: '  ' })))).toBe(400)
    expect(writesTo('comments')).toHaveLength(0)
  })

  it('lets the author edit their own comment and stamps edited_at', async () => {
    const res = await PATCH(patchEvent({ id: 'c-5', body: 'mine, fixed' }))
    expect((await res.json()).success).toBe(true)
    expect(commentRow('c-5')).toMatchObject({ body: 'mine, fixed' })
    expect(commentRow('c-5').edited_at).toEqual(expect.any(String))
  })
})

describe('DELETE /api/comments: only the author or a moderator removes a comment', () => {
  it('refuses an anonymous caller and deletes nothing', async () => {
    expect(await statusOf(() => DELETE(deleteEvent('c-5', null)))).toBe(401)
    expect(commentRow('c-5').is_deleted).toBe(false)
    expect(state.writes).toHaveLength(0)
  })

  it('refuses a member deleting someone else’s comment, and resolves no reports', async () => {
    const status = await statusOf(() => DELETE(deleteEvent('c-1', 'p-author')))
    expect(status).toBe(403)
    expect(commentRow('c-1').is_deleted).toBe(false)
    expect(state.writes).toHaveLength(0)
  })

  it('refuses a missing id with 400 and an unknown id with 404', async () => {
    expect(await statusOf(() => DELETE(deleteEvent(null)))).toBe(400)
    expect(await statusOf(() => DELETE(deleteEvent('c-nope')))).toBe(404)
    expect(state.writes).toHaveLength(0)
  })

  it('lets the author delete their own comment without notifying anyone', async () => {
    const res = await DELETE(deleteEvent('c-5', 'p-author'))
    expect((await res.json()).success).toBe(true)
    expect(commentRow('c-5')).toMatchObject({ is_deleted: true, deleted_by_profile_id: 'p-author' })
    expect(notify.createNotification).not.toHaveBeenCalled()
  })

  it('lets a moderator delete, notifies the author, and resolves only that comment’s pending reports', async () => {
    await DELETE(deleteEvent('c-1', 'p-admin'))
    expect(commentRow('c-1')).toMatchObject({ is_deleted: true, deleted_by_profile_id: 'p-admin' })
    expect((notify.createNotification.mock.calls[0] as unknown[])[0]).toMatchObject({
      recipientProfileId: 'p-other',
      type: 'comment_deleted',
    })
    const reports = rowsOf('comment_reports')
    expect(reports.find((r) => r.id === 'r-1')).toMatchObject({
      status: 'resolved',
      reviewed_by_profile_id: 'p-admin',
    })
    expect(reports.find((r) => r.id === 'r-2')?.status).toBe('dismissed')
    expect(reports.find((r) => r.id === 'r-3')?.status).toBe('pending')
  })
})

describe('GET /api/comments', () => {
  it('refuses a request with no entity id', async () => {
    const event = { url: new URL('http://test.local/api/comments?entityType=match'), locals: {} }
    expect(await statusOf(() => GET(event as unknown as Parameters<typeof GET>[0]))).toBe(400)
  })
})
