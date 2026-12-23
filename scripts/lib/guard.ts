/**
 * Guard mutating scripts against accidentally writing to a remote/production
 * Supabase database when `.env` points at production.
 *
 * Localhost targets (`127.0.0.1`, `localhost`, `[::1]`) are always allowed.
 * Any non-local target requires explicitly passing `--prod`.
 */
export function isLocalSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]'
    )
  } catch {
    return false
  }
}

export function assertWriteAllowed(
  actionLabel: string,
  opts: {
    url?: string
    argv?: readonly string[]
    /** Extra confirmation flag for non-idempotent one-off scripts. */
    requireForceFlag?: string
  } = {}
): void {
  const url = opts.url ?? process.env.SUPABASE_URL
  const argv = opts.argv ?? process.argv.slice(2)

  if (!url?.trim()) {
    throw new Error(`${actionLabel}: SUPABASE_URL is not set.`)
  }

  if (opts.requireForceFlag && !argv.includes(opts.requireForceFlag)) {
    throw new Error(
      `${actionLabel}: non-idempotent one-off script — pass ${opts.requireForceFlag} to confirm.`
    )
  }

  if (!isLocalSupabaseUrl(url) && !argv.includes('--prod')) {
    throw new Error(
      `${actionLabel}: refusing to write to non-local SUPABASE_URL (${url}) without --prod. ` +
        'Target local Supabase (.env.development.local) or re-run with --prod.'
    )
  }
}
