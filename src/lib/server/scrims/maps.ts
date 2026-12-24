// The maps a scrim request may ask for: every competitive map, with the season's pool marked.
/* eslint-disable @typescript-eslint/no-explicit-any -- the query builder's generic type is unwieldy here */
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { mapKey, resolveVetoPool, sanitizeMapPool } from '#lib/seasons/mapPool.ts'
import { getValorantMapList } from '#lib/server/valorant/maps.ts'
import { MAP_POOL, type MapOption } from '#lib/scrims/rules.ts'

/**
 * The season whose pool scrims follow: the active one, else the one taking signups, else the
 * newest league season. Between seasons (before the next is made active) that is the upcoming
 * season, so its pool is already flagged while teams scrim in preseason.
 */
async function loadPoolSeasonMetadata(): Promise<Record<string, unknown> | null> {
  const pick = async (filter: (q: any) => any) => {
    const { data } = await filter(supabaseAdmin.from('seasons').select('metadata, kind'))
      .limit(1)
      .maybeSingle()
    return data && data.kind !== 'external' ? (data.metadata as Record<string, unknown>) : null
  }
  return (
    (await pick((q) => q.eq('is_active', true))) ??
    (await pick((q) => q.eq('signups_open', true))) ??
    (await pick((q) =>
      q.neq('kind', 'external').order('starts_on', { ascending: false, nullsFirst: false })
    ))
  )
}

/**
 * Pool maps first (in the season's order), then every other competitive map by name, flagged
 * as outside the pool. Scrims aren't bound to the pool, so those stay choosable. With no pool
 * set for that season, nothing is flagged.
 */
export async function loadScrimMapOptions(): Promise<MapOption[]> {
  const [list, metadata] = await Promise.all([
    getValorantMapList().catch(() => []),
    loadPoolSeasonMetadata().catch(() => null),
  ])
  const pool = resolveVetoPool(metadata)
  const known = list.length ? list.map((m) => m.displayName) : [...MAP_POOL]
  const inPool = new Set(pool.map(mapKey))
  return sanitizeMapPool([...pool, ...known]).map((name) => ({
    name,
    inPool: pool.length === 0 || inPool.has(mapKey(name)),
  }))
}
