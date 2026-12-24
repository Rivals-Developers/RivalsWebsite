import { env } from '$env/dynamic/private'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import {
  addThreadMember,
  createPrivateThread,
  sendMessage,
  updateThread,
} from '#lib/server/discord-events/api.ts'
import { offerTimeLine } from './thread-messages'

export function previewConfig() {
  const token = env.LOCAL_SCRIM_TEST_TOKEN
  const guildId = env.LOCAL_SCRIM_TEST_GUILD
  const channel = env.LOCAL_SCRIM_TEST_CHANNEL
  return token && guildId && channel ? { token, guildId, channel } : null
}

export async function sendTestPreview(
  id: string,
  profileId: string,
  proposedAt: Date,
  blockCount: number
) {
  const config = previewConfig()
  if (!config) return
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('discord_id')
    .eq('id', profileId)
    .single()
  if (error || !data?.discord_id) throw new Error('Link Discord before testing private scrims.')
  const thread = await createPrivateThread(config, config.channel, 'Scrim Finder · Solo test')
  try {
    await addThreadMember(config, thread.id, data.discord_id)
    const time = offerTimeLine({ proposedAt, blockCount, mapCount: blockCount, maps: [] })
    const message = await sendMessage(config, thread.id, {
      content: ['**Solo scrim test**', time, 'Reply here or in Scrim Finder to test chat.'].join(
        '\n'
      ),
      allowed_mentions: { parse: [] },
    })
    const saved = await supabaseAdmin
      .from('scrim_offers')
      .update({
        discord_thread_id: thread.id,
        discord_message_id: message.id,
        discord_status: 'pending',
      })
      .eq('id', id)
      .eq('status', 'pending')
      .is('discord_thread_id', null)
      .select('id')
      .single()
    if (saved.error) throw saved.error
  } catch (e) {
    await updateThread(config, thread.id, { archived: true, locked: true })
    throw e
  }
}
