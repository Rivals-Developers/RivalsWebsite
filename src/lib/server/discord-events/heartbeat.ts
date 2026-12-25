import { dev } from '$app/env'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { runInBackground } from '#lib/server/background.ts'
import { isDryRun } from '#lib/server/discord/config.ts'

/*
 * Notices when the every-minute Discord sync stops. The sync records each run, and ordinary
 * requests check that record: a check scheduled in Supabase would stop along with the sync.
 */

const JOB = 'discord-sync'
/** How long the sync can be quiet before it counts as stopped. */
const STALE_MS = 10 * 60_000
/** How often one server instance looks. */
const CHECK_EVERY_MS = 5 * 60_000

let nextCheckAt = 0

/** Called when a sync finishes, even with errors: those are logged where they happen. */
export async function recordSyncRun(): Promise<void> {
  const { error } = await supabaseAdmin
    .from('job_runs')
    .upsert({ name: JOB, last_run_at: new Date().toISOString() })
  if (error) console.error('Failed to record the Discord sync run:', error)
}

async function checkSync(now: number): Promise<void> {
  const { data, error } = await supabaseAdmin
    .from('job_runs')
    .select('last_run_at')
    .eq('name', JOB)
    .maybeSingle()
  if (error) {
    console.warn('Failed to check the Discord sync:', error)
    return
  }
  if (!data || now - Date.parse(data.last_run_at) < STALE_MS) return
  // console.error also posts to the alerts channel, at most once an hour (../error-alerts.ts).
  console.error(
    `The Discord sync has stopped. It last ran at ${data.last_run_at}. See docs/discord-bot.md.`
  )
}

/** Check on the sync after this request, unless this instance did so recently. */
export function watchSync(pathname: string, now = Date.now()): void {
  // Local servers have no sync. A sync request is itself proof that it is running again.
  if (dev || isDryRun() || pathname === '/api/discord/sync' || now < nextCheckAt) return
  nextCheckAt = now + CHECK_EVERY_MS
  runInBackground('Discord sync check', () => checkSync(now))
}

/** Test helper. */
export function __resetWatch() {
  nextCheckAt = 0
}
