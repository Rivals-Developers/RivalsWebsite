import { error, json } from '@sveltejs/kit'
import type { RequestHandler } from './$types'

import { assertCanParticipate, requireProfile } from '#lib/server/auth/profile.ts'
import { logAdminAction } from '#lib/server/audit/admin-actions.ts'
import { vetoCommandSchema } from '#lib/matches/vetoCommand.ts'
import { changeVeto, loadVeto, loadVetoMatch, vetoActorFor } from '#lib/server/matches/veto.ts'

const command = vetoCommandSchema()

const response = ({ revision, veto }: Awaited<ReturnType<typeof loadVeto>>) =>
  json({ revision, veto }, { headers: { 'cache-control': 'no-store' } })

export const GET: RequestHandler = async ({ params }) =>
  response(loadVeto(await loadVetoMatch(params.id)))

export const POST: RequestHandler = async ({ locals, params, request }) => {
  const profile = await requireProfile(locals.user)
  assertCanParticipate(profile)
  const parsed = command.safeParse(await request.json().catch(() => null))
  if (!parsed.success) throw error(400, 'Invalid veto command.')

  const match = await loadVetoMatch(params.id)
  const isAdmin = profile.role === 'admin'
  const actor = await vetoActorFor(profile.id, match)
  if (!actor.teamId && !isAdmin)
    throw error(403, "Only a captain or stand-in of one of this match's teams can veto.")

  const { state, audit } = await changeVeto(match, parsed.data, { ...actor, isAdmin })
  if (audit) {
    await logAdminAction({
      ...audit,
      adminProfileId: profile.id,
      targetTable: 'matches',
      targetId: match.id,
    })
  }
  return response(state)
}
