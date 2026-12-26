import { error, json, type RequestHandler } from '@sveltejs/kit'
import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { syncMatchToDiscord } from '#lib/server/discord-events/sync.ts'
import { inBackground, postStreamDeleted, postStreamSaved } from '#lib/server/discord/announce.ts'

function normalizeOptional(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export const POST: RequestHandler = async ({ locals, params, request, url }) => {
  await requireAdmin(locals.user)

  const matchId = normalizeOptional(params.id)
  if (!matchId) throw error(400, 'Missing match id')

  const body = await request.json().catch(() => ({}))
  const platform = normalizeOptional(body.platform) ?? 'other'
  const streamUrl = normalizeOptional(body.streamUrl)
  const displayName = normalizeOptional(body.displayName)
  const status = normalizeOptional(body.status) ?? 'scheduled'
  const isPrimary = Boolean(body.isPrimary)

  if (!streamUrl) throw error(400, 'Stream URL is required')
  if (!['twitch', 'youtube', 'kick', 'other'].includes(platform))
    throw error(400, 'Invalid platform')
  if (!['scheduled', 'live', 'ended'].includes(status)) throw error(400, 'Invalid stream status')

  if (isPrimary) {
    await supabaseAdmin.from('match_streams').update({ is_primary: false }).eq('match_id', matchId)
  }

  const { data: created, error: createError } = await supabaseAdmin
    .from('match_streams')
    .insert({
      match_id: matchId,
      platform,
      stream_url: streamUrl,
      status,
      is_primary: isPrimary,
      metadata: {
        display_name: displayName,
      },
    })
    .select('id, match_id, platform, stream_url, status, is_primary, metadata')
    .single()

  if (createError || !created) throw error(500, createError?.message || 'Failed to add stream')
  // The event's location is the match's Twitch link.
  inBackground('event sync', () => syncMatchToDiscord(matchId, url.origin))
  inBackground('stream added', () => postStreamSaved(created.id as string))
  return json({ success: true, stream: created })
}

export const DELETE: RequestHandler = async ({ locals, params, request, url }) => {
  await requireAdmin(locals.user)

  const body = await request.json().catch(() => ({}))
  const streamId = normalizeOptional(body.streamId)
  if (!streamId) throw error(400, 'Missing streamId')

  const { error: deleteError } = await supabaseAdmin
    .from('match_streams')
    .delete()
    .eq('id', streamId)
  if (deleteError) throw error(500, 'Failed to delete stream')
  if (params.id) {
    const matchId = params.id
    inBackground('event sync', () => syncMatchToDiscord(matchId, url.origin))
  }
  inBackground('stream deleted', () => postStreamDeleted(streamId))

  return json({ success: true })
}

export const PATCH: RequestHandler = async ({ locals, params, request, url }) => {
  await requireAdmin(locals.user)

  const matchId = normalizeOptional(params.id)
  if (!matchId) throw error(400, 'Missing match id')

  const body = await request.json().catch(() => ({}))
  const streamId = normalizeOptional(body.streamId)
  const platform = normalizeOptional(body.platform) ?? 'other'
  const streamUrl = normalizeOptional(body.streamUrl)
  const displayName = normalizeOptional(body.displayName)
  const status = normalizeOptional(body.status) ?? 'scheduled'
  const isPrimary = Boolean(body.isPrimary)

  if (!streamId) throw error(400, 'Missing streamId')
  if (!streamUrl) throw error(400, 'Stream URL is required')
  if (!['twitch', 'youtube', 'kick', 'other'].includes(platform)) {
    throw error(400, 'Invalid platform')
  }
  if (!['scheduled', 'live', 'ended'].includes(status)) {
    throw error(400, 'Invalid stream status')
  }

  if (isPrimary) {
    await supabaseAdmin
      .from('match_streams')
      .update({ is_primary: false })
      .eq('match_id', matchId)
      .neq('id', streamId)
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('match_streams')
    .update({
      platform,
      stream_url: streamUrl,
      status,
      is_primary: isPrimary,
      metadata: {
        display_name: displayName,
      },
    })
    .eq('id', streamId)
    .eq('match_id', matchId)
    .select('id, match_id, platform, stream_url, status, is_primary, metadata')
    .single()

  if (updateError || !updated) throw error(500, updateError?.message || 'Failed to update stream')
  inBackground('event sync', () => syncMatchToDiscord(matchId, url.origin))
  inBackground('stream updated', () => postStreamSaved(streamId))
  return json({ success: true, stream: updated })
}
