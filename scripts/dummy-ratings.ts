/**
 * Test #ratings with throwaway players in the signup season.
 *
 *   npx tsx --env-file=.env --tsconfig scripts/tsconfig.json scripts/dummy-ratings.ts seed
 *   npx tsx --env-file=.env --tsconfig scripts/tsconfig.json scripts/dummy-ratings.ts clean
 *
 * `seed` adds DUMMY profiles with approved signups and syncs #ratings.
 * `clean` deletes them (matched by their `dummy-ratings|` auth0_sub) and syncs again.
 */
import { supabaseAdmin as db } from './lib/db'
import { assertWriteAllowed } from './lib/guard'
import { loadSignupSeason } from '$lib/server/signups/season'
import { syncRatingsList } from '$lib/server/discord/ratings'

const SUB_PREFIX = 'dummy-ratings|'
const DUMMIES = [
  { n: 1, rank: 'Radiant', score: 9.4 },
  { n: 2, rank: 'Immortal 3', score: 8.1 },
  { n: 3, rank: 'Immortal 1', score: 7.3 },
  { n: 4, rank: 'Ascendant 2', score: 6.2 },
  { n: 5, rank: 'Diamond 3', score: 5.0 },
]

const mode = process.argv[2]
if (mode !== 'seed' && mode !== 'clean') {
  throw new Error('Usage: dummy-ratings.ts seed|clean [--prod]')
}
assertWriteAllowed(`dummy-ratings ${mode}`)
const season = await loadSignupSeason()
if (!season) throw new Error('No signup season')

async function dummyProfileIds(): Promise<string[]> {
  const { data, error } = await db.from('profiles').select('id').like('auth0_sub', `${SUB_PREFIX}%`)
  if (error) throw new Error(error.message)
  return (data ?? []).map((p) => p.id as string)
}

if (mode === 'seed') {
  for (const d of DUMMIES) {
    const { data: profile, error: profileError } = await db
      .from('profiles')
      .upsert(
        {
          auth0_sub: `${SUB_PREFIX}${d.n}`,
          email: `dummy-ratings-${d.n}@example.invalid`,
          display_name: `DUMMY Rating ${d.n}`,
        },
        { onConflict: 'auth0_sub' }
      )
      .select('id')
      .single()
    if (profileError) throw new Error(`profile ${d.n}: ${profileError.message}`)

    const { error: signupError } = await db.from('player_signups').upsert(
      {
        profile_id: profile.id,
        season_id: season.id,
        discord_handle: `DUMMY_rating_${d.n}`,
        tracker_links: [],
        current_rank: d.rank,
        peak_rank: d.rank,
        computed_value: d.score,
        manual_adjustment: 0,
        status: 'approved',
        admin_notes:
          'Dummy signup for testing #ratings. Delete with scripts/dummy-ratings.ts clean.',
        reviewed_at: new Date().toISOString(),
      },
      { onConflict: 'profile_id,season_id' }
    )
    if (signupError) throw new Error(`signup ${d.n}: ${signupError.message}`)
    console.log(`Approved DUMMY_rating_${d.n} (${d.score})`)
  }
} else if (mode === 'clean') {
  const ids = await dummyProfileIds()
  if (ids.length) {
    const { error: signupError } = await db.from('player_signups').delete().in('profile_id', ids)
    if (signupError) throw new Error(signupError.message)
    const { error: profileError } = await db.from('profiles').delete().in('id', ids)
    if (profileError) throw new Error(profileError.message)
  }
  console.log(`Removed ${ids.length} dummy players`)
} else {
  throw new Error('Usage: dummy-ratings.ts seed|clean')
}

await syncRatingsList()
console.log(`Synced #ratings for ${season.name}`)
