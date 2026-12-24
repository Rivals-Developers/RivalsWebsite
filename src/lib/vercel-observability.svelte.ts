import { inject, pageview } from '@vercel/analytics'
import { injectSpeedInsights } from '@vercel/speed-insights'
import { dev } from '$app/env'
import { page } from '$app/state'

/**
 * Vercel Web Analytics and Speed Insights. Their own `/sveltekit` entry points import
 * `$app/stores`, which SvelteKit 3 removed. Call while a component initialises.
 */
export function trackVercelObservability() {
  let setRoute: ((route: string | null) => void) | undefined

  $effect(() => {
    const basePath = import.meta.env.VITE_VERCEL_OBSERVABILITY_BASEPATH
    const config = import.meta.env.VITE_VERCEL_OBSERVABILITY_CLIENT_CONFIG
    const framework = 'sveltekit'
    inject(
      { mode: dev ? 'development' : 'production', basePath, disableAutoTrack: true, framework },
      config
    )
    setRoute = injectSpeedInsights({ basePath, framework }, config)?.setRoute
  })

  $effect(() => {
    const route = page.route.id
    const path = page.url.pathname
    if (!route) return
    pageview({ route, path })
    setRoute?.(route)
  })
}
