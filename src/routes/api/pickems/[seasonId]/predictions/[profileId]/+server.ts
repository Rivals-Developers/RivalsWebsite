import { error, json, type RequestHandler } from '@sveltejs/kit'

import { loadRevealedPredictions } from '#lib/server/predictions.ts'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Someone's predictions on the matches that have started. */
export const GET: RequestHandler = async ({ params }) => {
  if (!UUID.test(params.seasonId!) || !UUID.test(params.profileId!)) throw error(404, 'Not found')
  return json(await loadRevealedPredictions(params.seasonId!, params.profileId!))
}
