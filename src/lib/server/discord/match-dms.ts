import { supabaseAdmin } from '#lib/supabase/admin.ts'

/*
 * Match-day DM opt-ins, set from Discord with `/match-dms on|off`
 * (discord_match_dm_optins). Everyone still gets the @mention in their match
 * thread; only opted-in players also get a DM.
 */

const TABLE = 'discord_match_dm_optins'

export async function setMatchDmOptIn(discordUserId: string, on: boolean): Promise<void> {
  const { error } = on
    ? await supabaseAdmin
        .from(TABLE)
        .upsert({ discord_user_id: discordUserId }, { onConflict: 'discord_user_id' })
    : await supabaseAdmin.from(TABLE).delete().eq('discord_user_id', discordUserId)
  if (error) throw new Error(`Failed to save the match DM setting: ${error.message}`)
}

/** Which of these Discord users opted in. A failed read DMs no one. */
export async function filterMatchDmOptIns(discordUserIds: string[]): Promise<string[]> {
  if (discordUserIds.length === 0) return []
  const { data, error } = await supabaseAdmin
    .from(TABLE)
    .select('discord_user_id')
    .in('discord_user_id', discordUserIds)
  if (error) {
    console.error('Failed to load match DM opt-ins:', error)
    return []
  }
  const optedIn = new Set((data ?? []).map((row) => row.discord_user_id as string))
  return discordUserIds.filter((id) => optedIn.has(id))
}
