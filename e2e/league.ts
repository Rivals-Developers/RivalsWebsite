// Two teams and one player without a team, for the tests only. The sandbox database is shared by
// every worktree, so the tests leave the seeded teams alone and remove everything they add.
import { execFileSync } from 'node:child_process'

// Always the local Supabase database (supabase/config.jsonc), whatever the environment says.
const LOCAL_DB = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'

const id = (kind: number, n: number) =>
  `e2e00000-000${kind}-4000-8000-${String(n).padStart(12, '0')}`

const team = (n: number, name: string, tag: string) => ({
  id: id(2, n),
  name,
  tag,
  players: [1, 2, 3, 4, 5].map((i) => ({ id: id(1, n * 10 + i), name: `${tag} Player ${i}` })),
})

export const north = team(1, 'E2E North', 'E2N')
export const south = team(2, 'E2E South', 'E2S')
export const newcomer = { id: id(1, 1), name: 'E2E Newcomer' }
/** Labels the import's batch, which outlives its match. */
export const IMPORT_NAME = 'E2E import'
export const admin = { name: 'Admin' }

function sql(statements: string) {
  execFileSync('psql', ['-Xq', '-1', '-v', 'ON_ERROR_STOP=1', LOCAL_DB], {
    input: statements,
    stdio: ['pipe', 'ignore', 'inherit'],
  })
}

const OURS = `::text like 'e2e00000-%'`
// Teams and players take their scrims, signups, stats and memberships with them.
const REMOVE = `
  delete from rate_limit_buckets where key like '%:e2e00000-%';
  delete from stat_import_batches where display_name = '${IMPORT_NAME}';
  delete from discord_posts where subject_id like '%:e2e00000-%';
  delete from leaderboard_entries where team_id${OURS};
  delete from riot_accounts where profile_id${OURS};
  delete from matches where team_a_id${OURS} or team_b_id${OURS};
  delete from teams where id${OURS};
  delete from profiles where id${OURS};
`

const add = ({ id, name, tag, players }: typeof north) => `
  insert into teams (id, name, tag, status, approval_status, approved_at, season_id)
    select '${id}', '${name}', '${tag}', 'active', 'approved', now(), id from seasons where is_active;
  -- Announced, or the started season's public pages would hide the team.
  insert into team_roster_announcements (team_id, kind) values ('${id}', 'initial');
  ${players.map(addPlayer).join('')}
  ${players
    .map(
      (p, i) => `insert into team_memberships (team_id, profile_id, player_name, role, joined_at)
        values ('${id}', '${p.id}', '${p.name}', '${i ? 'player' : 'captain'}', current_date - 28);`
    )
    .join('')}
`
const addPlayer = (p: { id: string; name: string }) =>
  // A linked Discord account, so the bot (a dry run here) can message them.
  `insert into profiles (id, auth0_sub, display_name, role, discord_id)
    values ('${p.id}', 'sandbox|${p.id}', '${p.name}', 'user', '9${p.id.slice(-12)}');`

export default function setup() {
  // First, in case an earlier run was stopped halfway.
  sql(REMOVE + add(north) + add(south) + addPlayer(newcomer))
  return () => sql(REMOVE)
}
