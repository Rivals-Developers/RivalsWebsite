/**
 * Keep only a same-origin path (e.g. "/matches/abc?x=1"). Anything a browser
 * would send off-site (`//host`, `/\host`, `/<tab>/host`, absolute URLs) is
 * rejected.
 */
export function toSameSitePath(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  // Parse as a browser would: `//host`, `/\host` and `/<tab>/host` all leave the site.
  const base = 'http://site.invalid'
  if (!raw.startsWith('/') || !URL.canParse(raw, base) || new URL(raw, base).origin !== base)
    return null
  return raw
}
