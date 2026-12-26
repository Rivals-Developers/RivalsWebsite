import { beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('$app/navigation', () => ({ refreshAll: h.refresh }))

import { restoreViewer } from './restore-viewer'

const session = vi.fn()

beforeEach(() => {
  document.cookie = 'signed_in=; path=/; max-age=0'
  document.documentElement.dataset.viewer = 'pending'
  h.refresh.mockReset()
  session.mockReset()
  vi.stubGlobal('fetch', async () => Response.json({ signedIn: session() }))
})

const hint = (value: string) => (document.cookie = `signed_in=${value}; path=/`)

it("loads a signed-in visitor's own data over a stored page", async () => {
  hint('1')
  let user = false
  h.refresh.mockImplementation(async () => (user = true))
  await restoreViewer(() => user)
  expect(h.refresh).toHaveBeenCalledOnce()
  expect(session).not.toHaveBeenCalled()
  expect(document.documentElement.dataset.viewer).toBeUndefined()
})

it('finds a login from before the hint existed', async () => {
  session.mockReturnValue(true)
  let user = false
  h.refresh.mockImplementation(async () => (user = true))
  await restoreViewer(() => user)
  expect(h.refresh).toHaveBeenCalledOnce()
  expect(document.cookie).toContain('signed_in=1')
})

it('asks a guest’s server once, then never again', async () => {
  session.mockReturnValue(false)
  await restoreViewer(() => false)
  await restoreViewer(() => false)
  expect(session).toHaveBeenCalledOnce()
  expect(h.refresh).not.toHaveBeenCalled()
})

it('stops trying once the session has ended', async () => {
  hint('1')
  session.mockReturnValue(false)
  await restoreViewer(() => false)
  await restoreViewer(() => false)
  expect(h.refresh).toHaveBeenCalledOnce()
})

it('does nothing when the page already knows the viewer', async () => {
  hint('1')
  await restoreViewer(() => true)
  expect(h.refresh).not.toHaveBeenCalled()
})
