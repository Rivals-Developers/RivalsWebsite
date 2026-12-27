// Agent and rank icons, as 96px WebP copies of the valorant-api.com originals. Those are
// 1024px PNGs of about 400 KB each, and the site shows them at 18 to 40px.
//
// To add an agent, save its icon as assets/agents/<name>.webp: lowercase, letters and digits
// only. It also needs portraits, see agent-portraits.ts. Rank files are named after the imageKey from parseRank() (#lib/ranks/ranks.ts).

// `no-inline` keeps them as files: Vite would put images this small into the page's script.
const agentFiles = import.meta.glob<string>('./assets/agents/*.webp', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})
const rankFiles = import.meta.glob<string>('./assets/ranks/*.webp', {
  eager: true,
  import: 'default',
  query: '?no-inline',
})

export const byFileName = (files: Record<string, string>) =>
  new Map(
    Object.entries(files).map(([path, url]) => [
      path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.')),
      url,
    ])
  )

const agentIcons = byFileName(agentFiles)
const rankIcons = byFileName(rankFiles)

/** Lowercase, letters and digits only, so "KAY/O" finds `kayo`. */
export const normalizeAgentKey = (v: string) => {
  const key = v.toLowerCase().replace(/[^a-z0-9]/g, '')
  // British spelling that shows up in some imported data.
  return key === 'harbour' ? 'harbor' : key
}

/** Url of an agent's icon, or null if the name is unknown. */
export function agentIconUrl(agentName: unknown): string | null {
  if (typeof agentName !== 'string') return null
  return agentIcons.get(normalizeAgentKey(agentName)) ?? null
}

/** Url of a rank icon given a rank imageKey (from parseRank), or null. */
export function rankIconUrlByKey(imageKey: string | null | undefined): string | null {
  if (!imageKey) return null
  return rankIcons.get(imageKey) ?? null
}
