import { isCalculatorOpen, loadSignupSeason } from '#lib/server/signups/season.ts'
import { loadApprovedSignupRatings } from '#lib/server/signups/ratings-list.ts'
import { webhookOptions, webhookUrlFor } from './config'
import { discordTimestamp, escapeMarkdown, ratingsListPayloads } from './embeds'
import { deletePost, getPost, upsertPost, type PostKey } from './posts'

/*
 * #ratings: one running list of the signup season's approved players,
 * highest rating first, split across as many messages as it needs. Kept apart
 * from announce.ts so scripts can run it without the OG image stack.
 */

/** Most messages the list may span; far beyond any real season, it just stops a runaway loop. */
const MAX_RATINGS_MESSAGES = 50

let ratingsSync: Promise<void> = Promise.resolve()

/**
 * Bring #ratings in line with the signup season's approved players. Each
 * message is edited in place (subject `<seasonId>:<part>`), new parts are
 * posted below, and parts the list no longer needs are deleted. Call it after
 * anything that approves, un-approves or re-rates a signup.
 */
export function syncRatingsList(): Promise<void> {
  // One sync at a time per instance, so two quick approvals don't race to post the same part.
  ratingsSync = ratingsSync.then(runRatingsSync, runRatingsSync)
  return ratingsSync
}

async function runRatingsSync() {
  const url = webhookUrlFor('ratings')
  if (!url) return
  const season = await loadSignupSeason()
  if (!season) return
  const key = ratingsPartKey(season.id)
  // Ratings stay private until they freeze, when the team calculator opens.
  // Until then the channel only says when they come out, which also replaces
  // any list posted earlier.
  const payloads = isCalculatorOpen(season)
    ? ratingsListPayloads(season.name, await loadApprovedSignupRatings(season.id)).slice(
        0,
        MAX_RATINGS_MESSAGES
      )
    : [{ content: heldMessage(season.name, season.calculator_opens_at) }]

  // In order, so each new part lands below the one before it.
  for (const [part, payload] of payloads.entries()) {
    await upsertPost(key(part), url, payload, webhookOptions())
  }
  for (let part = payloads.length; part < MAX_RATINGS_MESSAGES; part++) {
    if (!(await deletePost(key(part), url, webhookOptions()))) break
  }
}

function ratingsPartKey(seasonId: string) {
  return (part: number): PostKey => ({
    kind: 'ratings_list',
    subjectId: `${seasonId}:${part}`,
    channel: 'ratings',
  })
}

function heldMessage(seasonName: string, releaseAt: string | null): string {
  const title = `**${escapeMarkdown(seasonName)} player ratings**`
  const when = discordTimestamp(releaseAt, 'F')
  return when
    ? `${title}\nRatings are released ${when} (${discordTimestamp(releaseAt, 'R')}), when the team calculator opens.`
    : `${title}\nRatings are released when the team calculator opens.`
}

/**
 * Posts the full list once, right after ratings are released. Called from the
 * minute-by-minute Discord sync; after the first post following the release
 * time, approvals keep it current and this does nothing.
 */
export async function releaseRatingsListIfDue(): Promise<boolean> {
  if (!webhookUrlFor('ratings')) return false
  const season = await loadSignupSeason()
  if (!season?.calculator_opens_at || !isCalculatorOpen(season)) return false
  const first = await getPost(ratingsPartKey(season.id)(0))
  if (first && Date.parse(first.updatedAt) >= Date.parse(season.calculator_opens_at)) return false
  await syncRatingsList()
  return true
}
