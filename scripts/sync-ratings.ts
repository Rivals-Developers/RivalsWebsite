/**
 * Bring #ratings in line with the signup season's approved players.
 *
 *   npm run discord:sync-ratings -- --prod   # --prod required for non-local SUPABASE_URL
 *
 * The site resyncs #ratings itself when a signup changes through the admin
 * API. Run this after changing signups any other way, such as SQL in the
 * Supabase dashboard, which the site never hears about.
 */
import { assertWriteAllowed } from './lib/guard'
import { loadSignupSeason } from '#lib/server/signups/season.ts'
import { loadApprovedSignupRatings } from '#lib/server/signups/ratings-list.ts'
import { webhookUrlFor } from '#lib/server/discord/config.ts'
import { syncRatingsList } from '#lib/server/discord/ratings.ts'

assertWriteAllowed('discord:sync-ratings')

if (!webhookUrlFor('ratings')) throw new Error('No #ratings webhook configured; nothing to sync')
const season = await loadSignupSeason()
if (!season) throw new Error('No signup season; nothing to sync')

const approved = await loadApprovedSignupRatings(season.id)
await syncRatingsList()
console.log(`Synced #ratings for ${season.name}: ${approved.length} approved players`)
