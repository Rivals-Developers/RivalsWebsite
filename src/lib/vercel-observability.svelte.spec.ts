import { flushSync } from 'svelte'
import { expect, it, vi } from 'vitest'

const vercel = vi.hoisted(() => ({
  inject: vi.fn(),
  pageview: vi.fn(),
  setRoute: vi.fn(),
}))
vi.mock('@vercel/analytics', () => ({ inject: vercel.inject, pageview: vercel.pageview }))
vi.mock('@vercel/speed-insights', () => ({
  injectSpeedInsights: () => ({ setRoute: vercel.setRoute }),
}))
vi.mock('$app/state', () => {
  const page = $state({ route: { id: '/' }, url: new URL('https://rivals.test/') })
  return { page }
})

import { page } from '$app/state'
import { trackVercelObservability } from './vercel-observability.svelte.ts'

it('loads the scripts once and reports each page visited', () => {
  const stop = $effect.root(trackVercelObservability)
  flushSync()
  Object.assign(page, {
    route: { id: '/teams/[id]' },
    url: new URL('https://rivals.test/teams/7'),
  })
  flushSync()
  stop()

  expect(vercel.inject).toHaveBeenCalledTimes(1)
  expect(vercel.pageview.mock.calls).toEqual([
    [{ route: '/', path: '/' }],
    [{ route: '/teams/[id]', path: '/teams/7' }],
  ])
  expect(vercel.setRoute.mock.calls).toEqual([['/'], ['/teams/[id]']])
})
