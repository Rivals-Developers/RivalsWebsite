import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ invalidate: vi.fn(), refresh: vi.fn() }))
vi.mock('$app/navigation', () => ({ invalidate: h.invalidate, refreshAll: h.refresh }))

import { VIEWER_DEPENDENCY, restoreViewer } from './restore-viewer'

const session = vi.fn()

beforeEach(() => {
  document.cookie = 'signed_in=; path=/; max-age=0'
  document.documentElement.dataset.viewer = 'pending'
  h.invalidate.mockReset()
  h.refresh.mockReset()
  session.mockReset()
  vi.stubGlobal('fetch', async () => Response.json({ signedIn: session() }))
})

const hint = (value: string) => (document.cookie = `signed_in=${value}; path=/`)

it("loads a signed-in visitor's own data via viewer invalidation without refreshing shared page loads", async () => {
  hint('1')
  let user = false
  h.invalidate.mockImplementation(async () => (user = true))
  await restoreViewer(() => user)
  expect(h.invalidate).toHaveBeenCalledOnce()
  expect(h.invalidate).toHaveBeenCalledWith(VIEWER_DEPENDENCY)
  expect(h.refresh).not.toHaveBeenCalled()
  expect(session).not.toHaveBeenCalled()
  expect(document.documentElement.dataset.viewer).toBeUndefined()
})

it('runs a full refresh for admins so admin-only controls appear on shared pages', async () => {
  hint('1')
  let user = false
  h.invalidate.mockImplementation(async () => (user = true))
  await restoreViewer(
    () => user,
    () => true
  )
  expect(h.invalidate).toHaveBeenCalledWith(VIEWER_DEPENDENCY)
  expect(h.refresh).toHaveBeenCalledOnce()
})

it('finds a login from before the hint existed', async () => {
  session.mockReturnValue(true)
  let user = false
  h.invalidate.mockImplementation(async () => (user = true))
  await restoreViewer(() => user)
  expect(h.invalidate).toHaveBeenCalledOnce()
  expect(document.cookie).toContain('signed_in=1')
})

it('asks a guest’s server once, then never again', async () => {
  session.mockReturnValue(false)
  await restoreViewer(() => false)
  await restoreViewer(() => false)
  expect(session).toHaveBeenCalledOnce()
  expect(h.invalidate).not.toHaveBeenCalled()
})

it('stops trying once the session has ended', async () => {
  hint('1')
  session.mockReturnValue(false)
  await restoreViewer(() => false)
  await restoreViewer(() => false)
  expect(h.invalidate).toHaveBeenCalledOnce()
})

it('does nothing when the page already knows the viewer', async () => {
  hint('1')
  await restoreViewer(() => true)
  expect(h.invalidate).not.toHaveBeenCalled()
})
