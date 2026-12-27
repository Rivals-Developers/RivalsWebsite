// Each agent's official full-body art, cut to head and thighs with the head at the same height.
// Apart from icons.ts so that pages showing only icons don't carry these urls.
//
// To add an agent, save the same picture as assets/portraits/<name>.avif (600 x 645) and
// assets/portraits-small/<name>.avif (320 x 344), named like its icon.
import { byFileName, normalizeAgentKey } from './icons.ts'

const largeFiles = import.meta.glob<string>('./assets/portraits/*.avif', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})
const smallFiles = import.meta.glob<string>('./assets/portraits-small/*.avif', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})
const large = byFileName(largeFiles)
const small = byFileName(smallFiles)

/** Urls of an agent's portrait in both sizes, or null if there is no agent or it is unknown. */
export function agentPortrait(agent: string | null): { large: string; small: string } | null {
  const key = normalizeAgentKey(agent ?? '')
  const urls = { large: large.get(key), small: small.get(key) }
  return urls.large && urls.small ? { large: urls.large, small: urls.small } : null
}

/** Fetches a portrait ahead of time, so the player is there as soon as they step in. */
export function preloadPortrait(agent: string | null): void {
  const url = agentPortrait(agent)?.large
  if (!url) return
  const image = new Image()
  image.fetchPriority = 'low'
  image.src = url
}
