// Form parsing for the scrim server actions. Pure, so it is unit-tested.
import { MAP_POOL } from './rules'

export const MAX_OPEN_REQUESTS = 3
export const MAX_WINDOW_MS = 12 * 3_600_000
export const MAX_ADVANCE_MS = 14 * 86_400_000
const MAX_NOTE = 500
const MAX_CRUNCH = 200

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const text = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const date = (form: FormData, key: string) => {
  const d = new Date(text(form, key))
  return Number.isNaN(+d) ? null : d
}

export function parsePost(
  form: FormData,
  now: Date
): Parsed<{
  window_start: Date
  window_end: Date
  map_count: number
  maps: string[]
  note: string
  time_crunch: string
}> {
  const window_start = date(form, 'window_start')
  const window_end = date(form, 'window_end')
  if (!window_start || !window_end) return { ok: false, error: 'Pick a start and end time.' }
  if (window_end <= window_start)
    return { ok: false, error: 'The window must end after it starts.' }
  if (window_end <= now) return { ok: false, error: 'The window is already over.' }
  if (+window_end - +window_start > MAX_WINDOW_MS)
    return { ok: false, error: 'Keep the window to 12 hours or fewer.' }
  if (+window_start - +now > MAX_ADVANCE_MS)
    return { ok: false, error: 'Post requests within the next 14 days.' }
  const map_count = Number(text(form, 'map_count'))
  if (!Number.isInteger(map_count) || map_count < 1 || map_count > 5)
    return { ok: false, error: 'Choose 1 to 5 maps.' }
  const maps = form.getAll('maps').map(String)
  if (maps.some((m) => !(MAP_POOL as readonly string[]).includes(m)))
    return { ok: false, error: 'Choose maps from the current map pool.' }
  if (new Set(maps).size !== maps.length || maps.length > map_count)
    return { ok: false, error: 'Choose at most one map for each map to play.' }
  const note = text(form, 'note')
  if (note.length > MAX_NOTE)
    return { ok: false, error: 'Keep the note to 500 characters or fewer.' }
  const time_crunch = text(form, 'time_crunch')
  if (time_crunch.length > MAX_CRUNCH)
    return { ok: false, error: 'Keep the time crunch note to 200 characters or fewer.' }
  return { ok: true, value: { window_start, window_end, map_count, maps, note, time_crunch } }
}

export function parseOffer(
  form: FormData
): Parsed<{ request_id: string; proposed_at: Date; block_count?: number; note: string }> {
  const request_id = text(form, 'request_id')
  const proposed_at = date(form, 'proposed_at')
  if (!request_id || !proposed_at) return { ok: false, error: 'Pick a time.' }
  const note = text(form, 'note')
  if (note.length > MAX_NOTE)
    return { ok: false, error: 'Keep the note to 500 characters or fewer.' }
  const block_count = form.has('block_count') ? Number(text(form, 'block_count')) : undefined
  if (
    block_count !== undefined &&
    (!Number.isInteger(block_count) || block_count < 1 || block_count > 5)
  )
    return { ok: false, error: 'Choose 1 to 5 hours.' }
  return { ok: true, value: { request_id, proposed_at, block_count, note } }
}
