// One-off backup helper: dumps every public table via the REST API into a
// timestamped JSON snapshot, so a migration can be rolled back by re-inserting.
// Direct Postgres access (pg_dump) isn't available in this environment, so we
// go through Supabase's PostgREST endpoint instead.
import { writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { supabaseAdmin } from './lib/db'

const TABLES = [
  'accolade_assignments',
  'accolade_auto_dismissals',
  'accolades',
  'admin_actions',
  'articles',
  'bug_reports',
  'comment_reports',
  'comment_votes',
  'comments',
  'discord_match_dm_optins',
  'discord_match_events',
  'discord_posts',
  'discord_thread_vetoes',
  'hall_of_fame_entries',
  'leaderboard_adjustments',
  'leaderboard_announced_order',
  'leaderboard_entries',
  'match_maps',
  'match_player_subs',
  'match_proposals',
  'match_reports',
  'match_stat_reassignments',
  'match_streams',
  'matches',
  'notifications',
  'pickem_events',
  'pickem_matches',
  'pickem_submissions',
  'match_predictions',
  'player_match_map_stats',
  'player_match_stats',
  'player_registration',
  'player_signups',
  'profiles',
  'rate_limit_buckets',
  'review_flags',
  'riot_accounts',
  'riot_rank_history',
  'riot_season_ranks',
  'rivals_group_stats',
  'scrim_offers',
  'scrim_requests',
  'seasons',
  'site_content',
  'stat_import_batches',
  'stat_import_errors',
  'stat_record_overrides',
  'stat_records',
  'team_invites',
  'team_memberships',
  'team_roster_announcements',
  'teams',
]

const PAGE_SIZE = 1000

async function dumpTable(table: string): Promise<unknown[]> {
  const rows: unknown[] = []
  let from = 0
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select('*')
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  return rows
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dir = path.join('scripts', 'backups', stamp)
  mkdirSync(dir, { recursive: true })

  const manifest: Record<string, number> = {}
  for (const table of TABLES) {
    const rows = await dumpTable(table)
    writeFileSync(path.join(dir, `${table}.json`), JSON.stringify(rows, null, 2))
    manifest[table] = rows.length
    console.log(`${table}: ${rows.length} rows`)
  }
  writeFileSync(
    path.join(dir, '_manifest.json'),
    JSON.stringify({ stamp, tables: manifest }, null, 2)
  )
  console.log(`\nBackup written to ${dir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
