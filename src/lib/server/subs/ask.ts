// A captain asking an unsigned player to join as the team's sub: one bot DM per player and team.
// Rosters are changed by admins, so this only puts the two in touch.
import { isDryRun, siteUrl } from '#lib/server/discord/config.ts'
import { escapeMarkdown } from '#lib/server/discord/embeds.ts'
import { sendOnce } from '#lib/server/discord/posts.ts'
import {
  DiscordApiError,
  discordConfig,
  sendDirectMessage,
} from '#lib/server/discord-events/api.ts'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { leagueTeamsOf, type Side } from '#lib/server/scrims/sides.ts'
import { loadAvailability } from '#lib/server/subs/listings.ts'
import { SUB_REQUEST_KIND, subRequestSubject } from '#lib/subs.ts'
import { AVAILABILITY_PATH, subRequestText } from '#lib/subs-message.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type AskResult = { ok: true } | { ok: false; status: number; error: string }

const refuse = (status: number, error: string): AskResult => ({ ok: false, status, error })

export async function askToSign(
  side: Side,
  target: { profileId: string },
  now: Date
): Promise<AskResult> {
  if (side.column !== 'team_id') return refuse(403, 'Only captains and managers can sign a sub.')
  if (target.profileId === side.profileId) return refuse(400, 'You can’t sign yourself.')

  const [availability, directory, teams, { data: team }] = await Promise.all([
    loadAvailability(target.profileId, now),
    loadPlayerDirectory([target.profileId, side.profileId]),
    leagueTeamsOf([target.profileId]),
    supabaseAdmin.from('teams').select('name').eq('id', side.id).maybeSingle(),
  ])
  const player = directory.get(target.profileId)
  const signedTo = teams.get(target.profileId)
  if (signedTo === side.id) return refuse(409, 'That player is already on your team.')
  if (signedTo) return refuse(409, 'That player has signed to another team.')
  if (!availability || !player || isRestrictedRole(player.role))
    return refuse(409, 'That player is no longer looking for a team.')

  const discordId = player.discord_id
  if (!discordId)
    return refuse(409, 'That player has no Discord account linked, so the bot can’t message them.')

  const captain = directory.get(side.profileId)
  if (!captain?.discord_id)
    return refuse(409, 'Your account has no Discord linked, so the player couldn’t reply to you.')
  const captainName = escapeMarkdown(captain.display_name || 'A captain')
  const body = {
    content: subRequestText({
      captain: `**${captainName}**`,
      team: `**${escapeMarkdown(team?.name ?? 'their team')}**`,
      replyTo: `<@${captain.discord_id}>`,
      teamUrl: `<${siteUrl()}/teams/${side.id}>`,
      availabilityUrl: `<${siteUrl()}${AVAILABILITY_PATH}>`,
    }),
    // Names are user input: nothing in this message may ping.
    allowed_mentions: { parse: [] },
  }

  const byHand = player.discord_username
    ? ` Message them yourself: ${player.discord_username}.`
    : ''
  const config = discordConfig()
  if (!config && !isDryRun()) return refuse(503, `The Discord bot isn’t set up here.${byHand}`)

  let closed = false
  const sent = await sendOnce(
    {
      kind: SUB_REQUEST_KIND,
      subjectId: subRequestSubject(side.id, target.profileId),
      channel: 'dm',
    },
    async () => {
      if (isDryRun() || !config) {
        console.log(`[discord dry run] DM ${discordId}:`, JSON.stringify(body))
        return 'dry-run'
      }
      try {
        return (await sendDirectMessage(config, discordId, body)).id
      } catch (err) {
        // 50007: they don't accept DMs from the server's members.
        if (!(err instanceof DiscordApiError && /\b50007\b/.test(err.message))) throw err
        closed = true
        return null
      }
    }
  )
  if (sent === 'skipped') return refuse(409, 'Your team already asked this player.')
  if (closed) return refuse(409, `Their Discord DMs are closed.${byHand}`)
  if (sent === 'failed') return refuse(502, `Discord didn’t take the message.${byHand}`)
  return { ok: true }
}
