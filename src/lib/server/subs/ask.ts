// A captain asking an available player to sub: one bot DM per player, team and match.
import { isDryRun, siteUrl } from '#lib/server/discord/config.ts'
import { discordTimestamp, escapeMarkdown } from '#lib/server/discord/embeds.ts'
import { sendOnce } from '#lib/server/discord/posts.ts'
import {
  DiscordApiError,
  discordConfig,
  sendDirectMessage,
} from '#lib/server/discord-events/api.ts'
import { isRestrictedRole } from '#lib/server/auth/profile.ts'
import { loadPlayerDirectory } from '#lib/server/players/directory.ts'
import { leagueTeamsOf, type Side } from '#lib/server/scrims/sides.ts'
import {
  loadAvailability,
  loadTeamMatches,
  loadUpcomingMatches,
} from '#lib/server/subs/listings.ts'
import { loadPlayerFacts, loadRoster, loadSeasonRules } from '#lib/server/subs/players.ts'
import { canPlayAt, SUB_REQUEST_KIND, subRequestSubject } from '#lib/subs.ts'
import { AVAILABILITY_PATH, subRequestText } from '#lib/subs-message.ts'
import { fitOf, lineupOf, missingPick } from '#lib/subs-fit.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type AskResult = { ok: true } | { ok: false; status: number; error: string }

const refuse = (status: number, error: string): AskResult => ({ ok: false, status, error })

export async function askToSub(
  side: Side,
  target: { profileId: string; matchId: string; outId: string; playingIds: string[] },
  now: Date
): Promise<AskResult> {
  if (side.column !== 'team_id') return refuse(403, 'Only captains and managers can ask for a sub.')
  if (target.profileId === side.profileId) return refuse(400, 'You can’t ask yourself to sub.')

  const [matches, availability, directory, teams, { data: team }] = await Promise.all([
    loadUpcomingMatches(side.id, now),
    loadAvailability(target.profileId, now),
    loadPlayerDirectory([target.profileId, side.profileId]),
    leagueTeamsOf([target.profileId]),
    supabaseAdmin.from('teams').select('name').eq('id', side.id).maybeSingle(),
  ])
  const match = matches.find((m) => m.id === target.matchId)
  if (!match) return refuse(404, 'That match has started or is no longer yours. Pick another.')
  const player = directory.get(target.profileId)
  if (!availability || !player || isRestrictedRole(player.role))
    return refuse(409, 'That player is no longer available.')
  if (!canPlayAt(availability, match.scheduledAt))
    return refuse(409, 'That player isn’t available when this match starts.')
  const ownTeam = teams.get(target.profileId)
  if (ownTeam === match.opponentId)
    return refuse(409, 'That player is on the team you are playing.')
  if (ownTeam === side.id) return refuse(409, 'That player is already on your team.')

  const rules = await loadSeasonRules(now)
  const [roster, facts, teamMatches] = await Promise.all([
    loadRoster(side.id, rules, { withStats: false }),
    loadPlayerFacts([target.profileId], rules, { withStats: false }),
    loadTeamMatches(ownTeam ? [ownTeam] : [], now),
  ])
  const lineup = lineupOf(roster, target.outId, target.playingIds)
  const missing = missingPick(lineup, rules.limits)
  if (missing) return refuse(400, missing)
  const sub = facts.get(target.profileId)
  if (!sub) return refuse(409, 'That player is no longer available.')
  const fit = fitOf(
    { ...sub, teamMatches: teamMatches.get(ownTeam ?? '') ?? [] },
    match,
    lineup,
    rules.limits
  )
  if (fit?.kind === 'no') return refuse(409, fit.text)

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
      opponent: `**${escapeMarkdown(match.opponent)}**`,
      when: discordTimestamp(match.scheduledAt),
      replyTo: `<@${captain.discord_id}>`,
      matchUrl: `<${siteUrl()}/matches/${match.id}>`,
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
      subjectId: subRequestSubject(match.id, side.id, target.profileId),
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
  if (sent === 'skipped')
    return refuse(409, 'Your team already asked this player about this match.')
  if (closed) return refuse(409, `Their Discord DMs are closed.${byHand}`)
  if (sent === 'failed') return refuse(502, `Discord didn’t take the message.${byHand}`)
  return { ok: true }
}
