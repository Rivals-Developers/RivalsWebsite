import type { VetoActionRow } from '#lib/matches/veto.ts'
/**
 * Map art from valorant-api.com, used to illustrate the map-veto list.
 *
 * The public API needs no key. We fetch the full map list once and cache it for
 * the server's lifetime (refreshed daily), so a page with a veto only ever pays
 * for the request the first time — and never if the veto has no maps to show.
 */

/** A single Valorant map's name and art URLs (hosted on the api's CDN). */
export type ValorantMapArt = {
  displayName: string
  /** Loading-screen key art — landscape, but ~3MB, so unused for thumbnails. */
  splash: string
  /** Light (~80KB) list thumbnail shown on the veto; falls back to splash. */
  listViewIcon: string
  /** Top-down minimap (the api's `displayIcon`), for the veto demo's layout view. */
  minimap: string | null
  /**
   * A standard 5v5 competitive (Search & Destroy) map. The api's list also
   * carries TDM maps, the practice range, and basic training; only the
   * competitive maps carry a `tacticalDescription`, which is what we key on.
   */
  competitive: boolean
}

type MapLookup = Map<string, ValorantMapArt>

const MAPS_URL = 'https://valorant-api.com/v1/maps'
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const FAILURE_BACKOFF_MS = 5 * 60 * 1000
const FETCH_TIMEOUT_MS = 4000

let cache: { at: number; lookup: MapLookup } | null = null
let retryAfter = 0
let inFlight: Promise<MapLookup> | null = null

/** Collapse a name to a comparison key: lowercase, letters and digits only. */
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')

/** List-view thumbnail for a stored map name, or null when it isn't recognized. */
export function mapThumbFor(lookup: MapLookup, name: string | null | undefined): string | null {
  if (!name) return null
  return lookup.get(normalize(name))?.listViewIcon ?? null
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

async function fetchLookup(): Promise<MapLookup> {
  const lookup: MapLookup = new Map()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(MAPS_URL, { signal: controller.signal })
    if (!res.ok) return lookup
    const body = (await res.json()) as {
      data?: Array<{
        displayName?: string
        splash?: string
        listViewIcon?: string
        displayIcon?: string | null
        tacticalDescription?: string | null
      }>
    }
    for (const map of body.data ?? []) {
      if (!map.displayName || !map.splash) continue
      lookup.set(normalize(map.displayName), {
        displayName: map.displayName,
        splash: map.splash,
        listViewIcon: map.listViewIcon ?? map.splash,
        minimap: map.displayIcon ?? null,
        competitive: Boolean(map.tacticalDescription),
      })
    }
  } catch {
    // Offline or timed out — the caller falls back to plain veto text.
  } finally {
    clearTimeout(timer)
  }
  return lookup
}

/** Top-down minimap for a stored map name, or null when it isn't recognized. */
export function mapMinimapFor(lookup: MapLookup, name: string): string | null {
  return lookup.get(normalize(name))?.minimap ?? null
}

/**
 * Cached map-name → art lookup. Failed fetches back off for 5 minutes (while
 * retaining any last-known-good map list) so an upstream outage doesn't stall
 * every uncached SSR render for the full 4-second timeout.
 */
export async function getValorantMapLookup(): Promise<MapLookup> {
  const now = Date.now()
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.lookup
  if (now < retryAfter) return cache?.lookup ?? new Map()
  if (inFlight) return inFlight
  inFlight = fetchLookup()
    .then((lookup) => {
      if (lookup.size > 0) {
        cache = { at: Date.now(), lookup }
        retryAfter = 0
      } else {
        retryAfter = Date.now() + FAILURE_BACKOFF_MS
      }
      return cache?.lookup ?? lookup
    })
    .finally(() => {
      inFlight = null
    })
  return inFlight
}

/**
 * Competitive map-art list, sorted by name — the source for the admin map-pool
 * picker. TDM maps, the range, and basic training are filtered out so a season
 * pool can only be built from standard 5v5 competitive maps. Empty when the
 * fetch fails, so callers should treat an empty list as "not loaded" rather
 * than "no maps exist".
 */
export async function getValorantMapList(): Promise<ValorantMapArt[]> {
  const lookup = await getValorantMapLookup()
  return Array.from(lookup.values())
    .filter((map) => map.competitive)
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
}

/** One map-pool entry resolved against the art list. */
export type MapPoolEntry = {
  /** Canonical map name when recognized, otherwise the stored string as-is. */
  name: string
  /** Wide list-view thumbnail URL, or null when the name isn't a known map. */
  image: string | null
}

/**
 * Resolve a season's stored map-pool names to art, keeping the admin's order.
 * Uses the light list-view thumbnail: the event page shows the pool as a
 * compact strip, where the full splash art would be a heavy download for a
 * 30px-tall image. An unrecognized name still renders, it just carries no image.
 */
export function resolveMapPool(names: string[], lookup: MapLookup): MapPoolEntry[] {
  return names.map((name) => {
    const art = lookup.get(normalize(name))
    return { name: art?.displayName ?? name, image: art?.listViewIcon ?? null }
  })
}

/** What a veto line does to its map — drives the pick/ban color scheme. */
type VetoAction = 'ban' | 'pick' | 'decider' | null

/** A veto line resolved against the map list. */
type VetoStep = {
  /** The raw admin line, kept as the accessible label and text fallback. */
  text: string
  /** Canonical map name, when one was recognized in the line. */
  mapName: string | null
  /** Map thumbnail URL (list-view art), or null when unrecognized. */
  image: string | null
  /** The line minus the map name, e.g. "Ban: Team A" — null when there's none. */
  label: string | null
  /** Ban / pick / decider, sniffed from the line so the UI can color it. */
  action: VetoAction
  /** Who banned or picked, as written ("VP picks Pearl"); null when the line has no such shape. */
  team: string | null
  /** The "· NVG starts Defender" tail the in-site veto and the Discord import write. */
  side: { team: string; side: 'Attacker' | 'Defender' } | null
}

/**
 * Classify a veto line as a ban, pick, or decider from its wording. Admin lines
 * are free-form ("Ban: Team A - Haven", "Decider", "Team B picks Lotus"), so we
 * just look for the verb anywhere in the line.
 */
function detectVetoAction(text: string): VetoAction {
  const lower = text.toLowerCase()
  if (/\bban(?:s|ned|ning)?\b/.test(lower)) return 'ban'
  // "Haven remains", "Bind final", "Lotus left over", "last map: Split" …
  if (/\b(?:decider|deciding|remains?|remaining|left\s*over|leftover|final|last)\b/.test(lower))
    return 'decider'
  if (/\bpick(?:s|ed|ing)?\b/.test(lower)) return 'pick'
  return null
}

const VETO_TEAM_RE = /^(.+?)\s+(?:bans?|banned|picks?|picked)\b/i
const VETO_SIDE_RE = /·\s*(.+?)\s+starts\s+(Attack(?:er)?|Defen(?:der|ce|se))\b/i

/** Find the longest known map name in a free-form or normalized veto line. */
export function parseVetoLine(
  line: string,
  lookup: Map<string, Pick<ValorantMapArt, 'displayName' | 'listViewIcon'>>
): VetoStep {
  const text = line.trim()
  let best: Pick<ValorantMapArt, 'displayName' | 'listViewIcon'> | null = null
  for (const art of lookup.values()) {
    const re = new RegExp(`\\b${escapeRegExp(art.displayName)}\\b`, 'i')
    if (!re.test(text)) continue
    if (!best || art.displayName.length > best.displayName.length) best = art
  }

  const label = best
    ? text
        .replace(new RegExp(`\\b${escapeRegExp(best.displayName)}\\b`, 'i'), '')
        .replace(/\s{2,}/g, ' ')
        .replace(/^[\s:_—–·-]+|[\s:_—–·-]+$/g, '')
        .trim()
    : null
  const side = VETO_SIDE_RE.exec(text)
  return {
    text,
    mapName: best?.displayName ?? null,
    image: best?.listViewIcon ?? null,
    label: label || null,
    action: detectVetoAction(text),
    team: VETO_TEAM_RE.exec(side ? text.slice(0, side.index) : text)?.[1]?.trim() ?? null,
    side: side
      ? { team: side[1].trim(), side: /^att/i.test(side[2]) ? 'Attacker' : 'Defender' }
      : null,
  }
}

export function resolveVetoActions(
  actions: VetoActionRow[],
  nameOf: (id: string) => string,
  lookup: MapLookup
): VetoStep[] {
  const steps: VetoStep[] = []
  for (const row of actions) {
    if (row.kind === 'side') {
      const step = steps.at(-1)
      if (step && row.side) {
        const team = nameOf(row.teamId)
        step.side = { team, side: row.side }
        step.text += ` · ${team} starts ${row.side}`
      }
      continue
    }

    const team = row.kind === 'decider' ? null : nameOf(row.teamId)
    const verb = row.kind === 'ban' ? 'bans' : 'picks'
    steps.push({
      text: team ? `${team} ${verb} ${row.map}` : `${row.map} decider`,
      mapName: row.map,
      image: mapThumbFor(lookup, row.map),
      action: row.kind,
      team,
      side: null,
      label: null,
    })
  }
  return steps
}
