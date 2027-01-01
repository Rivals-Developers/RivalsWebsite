import { timingSafeEqual } from 'node:crypto'
import { error, json, type RequestHandler } from '@sveltejs/kit'
import { env } from '#lib/server/env.ts'
import { runDiscordSync } from '#lib/server/discord-events/sync.ts'
import { discordConfig } from '#lib/server/discord-events/api.ts'
import { recordSyncRun } from '#lib/server/discord-events/heartbeat.ts'
import { runThreadSync, type ThreadSyncReport } from '#lib/server/discord-bot/thread-sync.ts'
import { runRoleSync } from '#lib/server/discord-roles/sync.ts'
import { runNameSync } from '#lib/server/players/discord-names.ts'
import { releaseRatingsListIfDue } from '#lib/server/discord/ratings.ts'
import { runScrimSync, type ScrimSyncReport } from '#lib/server/scrims/discord.ts'

/**
 * The scheduled run of the Discord sync: match events both ways, the match
 * scheduling threads, the scrim finder's posts and threads, team roles, and players' Discord usernames. Supabase pg_cron calls it every minute with
 * `Authorization: Bearer <DISCORD_SYNC_SECRET>` (see docs/discord-bot.md).
 */

function authorized(header: string | null): boolean {
  const secret = env.DISCORD_SYNC_SECRET?.trim()
  if (!secret || !header) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const given = Buffer.from(header.trim())
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** Scheduling threads: linked, closed, vetoes imported. Never throws. */
async function syncThreads(origin: string): Promise<ThreadSyncReport> {
  const config = discordConfig()
  if (!config) return { configured: false, linked: 0, closed: 0, vetoes: 0, prompts: 0, errors: [] }
  try {
    return await runThreadSync(config, origin)
  } catch (err) {
    return {
      configured: true,
      linked: 0,
      closed: 0,
      vetoes: 0,
      prompts: 0,
      errors: [(err as Error).message],
    }
  }
}

/** Scrim announcements and offer threads. Never throws. */
async function syncScrims(origin: string): Promise<ScrimSyncReport> {
  const config = discordConfig()
  if (!config)
    return {
      configured: false,
      announced: 0,
      unannounced: 0,
      opened: 0,
      updated: 0,
      reminded: 0,
      errors: [],
    }
  return runScrimSync(config, origin)
}

const handler: RequestHandler = async ({ request, url }) => {
  if (!authorized(request.headers.get('authorization'))) throw error(401, 'Unauthorized')
  // The jobs don't depend on each other, so one failing doesn't stop the others.
  const [events, threads, scrims, names, roles, ratingsReleased] = await Promise.all([
    runDiscordSync(url.origin).catch((err: Error) => err),
    syncThreads(url.origin),
    syncScrims(url.origin),
    runNameSync(discordConfig()),
    runRoleSync(),
    // Posts #ratings once, the first run after ratings freeze at the calculator open time.
    releaseRatingsListIfDue().catch((err: Error) => {
      console.error('Ratings release failed:', err)
      return false
    }),
  ])
  await recordSyncRun()
  if (threads.errors.length > 0) console.error('Discord thread sync errors:', threads.errors)
  if (scrims.errors.length > 0) console.error('Discord scrim sync errors:', scrims.errors)
  if (names.errors.length > 0) console.error('Discord name sync errors:', names.errors)
  if (roles.errors.length > 0) console.error('Discord role sync errors:', roles.errors)
  if (events instanceof Error) {
    console.error('Discord event sync failed:', events)
    return json(
      { error: 'Discord event sync failed', threads, scrims, names, roles },
      { status: 502 }
    )
  }
  if (events.errors.length > 0) console.error('Discord event sync errors:', events.errors)
  return json({ ...events, threads, scrims, names, roles, ratingsReleased })
}

export const GET = handler
export const POST = handler
