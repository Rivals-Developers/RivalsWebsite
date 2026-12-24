import { dev } from '$app/env'
import { error, json } from '@sveltejs/kit'
import { getDemoVeto, updateDemoVeto } from '#lib/server/matches/demo-veto.ts'
import { vetoCommandSchema } from '#lib/matches/vetoCommand.ts'
import { z } from 'zod'
import type { RequestHandler } from './$types'

const headers = { 'cache-control': 'no-store' }
const command = vetoCommandSchema(z.string().min(1))

export const GET: RequestHandler = () => {
  if (!dev) error(404)
  return json(getDemoVeto(), { headers })
}

export const POST: RequestHandler = async ({ request }) => {
  if (!dev) error(404)
  const parsed = command.safeParse(await request.json().catch(() => null))
  if (!parsed.success) error(400, 'Invalid veto command.')
  const viewer = request.headers.get('x-demo-viewer') ?? 'admin'
  return json(updateDemoVeto(parsed.data, viewer), { headers })
}
