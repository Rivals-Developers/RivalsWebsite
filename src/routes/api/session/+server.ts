import { json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'

/** Whether this browser holds a valid session, for pages served from the CDN. */
export const GET: RequestHandler = ({ locals }) =>
  json({ signedIn: Boolean(locals.session) }, { headers: { 'cache-control': 'private, no-store' } })
