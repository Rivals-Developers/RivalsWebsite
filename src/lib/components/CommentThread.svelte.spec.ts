import { expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import CommentThread from './CommentThread.svelte'
import type { CommentNode } from '#lib/server/comments/index.ts'

const comment = (body: string): CommentNode => ({
  id: body,
  body,
  is_deleted: false,
  created_at: '2026-01-01T00:00:00Z',
  edited_at: null,
  author: { id: 'p', name: 'Ace', role: null },
  report_count: 0,
  score: 0,
  viewer_vote: 0,
  replies: [],
})
const props = { entityType: 'player' as const, entityId: 'p1', viewerId: 'me' }

it('keeps the thread and a half-written comment while a newer thread streams in', async () => {
  const screen = await render(CommentThread, { ...props, comments: [comment('first')] })
  await screen.getByPlaceholder('Add a comment').fill('my draft')

  let arrive = (_thread: CommentNode[]) => {}
  await screen.rerender({ comments: new Promise<CommentNode[]>((resolve) => (arrive = resolve)) })
  await expect.element(screen.getByText('first')).toBeVisible()

  arrive([comment('second')])
  await expect.element(screen.getByText('second')).toBeVisible()
  await expect.element(screen.getByPlaceholder('Add a comment')).toHaveValue('my draft')
})

it('says so while the first thread is on its way, and when it fails', async () => {
  let fail = (_reason: Error) => {}
  const comments = new Promise<CommentNode[]>((_resolve, reject) => (fail = reject))
  const screen = await render(CommentThread, { ...props, comments })
  await expect.element(screen.getByText('Loading comments')).toBeVisible()
  await expect.element(screen.getByText('No comments yet')).not.toBeInTheDocument()
  fail(new Error('cut off'))
  await expect.element(screen.getByText('could not be loaded')).toBeVisible()
})
