import { LEAGUE_TIME_ZONE } from '#lib/meta.ts'
import { getViewerProfileId } from '#lib/server/auth/viewer.ts'
import { loadLeaderboard } from '#lib/server/rivalsdle/games.ts'
import type { PageServerLoad } from './$types'

const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: LEAGUE_TIME_ZONE })

export const load: PageServerLoad = async ({ locals }) => {
  const now = new Date()
  const [board, viewerId] = await Promise.all([
    loadLeaderboard(now),
    getViewerProfileId(locals.user),
  ])
  return { ...board, viewerId, monthName: MONTH.format(now) }
}
