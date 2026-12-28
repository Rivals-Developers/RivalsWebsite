import { escapeMarkdown } from './embeds'

/*
 * Team role pings, shared by the match and scrim threads. A team's Discord
 * role is `teams.discord_role_id`, set in Admin → Teams once the role exists.
 * Until then each caller falls back: a bold name, or the people themselves.
 */

/** A team as a ping needs it. */
export type PingTeam = { id: string; name: string; discord_role_id?: string | null }

type MaybeTeam = PingTeam | null | undefined

/** What the `teams.discord_role_id` check constraint accepts. */
const ROLE_ID_RE = /^\d{5,25}$/

export function isRoleId(value: string | null | undefined): value is string {
  return !!value && ROLE_ID_RE.test(value)
}

/** `<@&role>`, or the team's name in bold when it has no role yet. */
export function teamMention(team: MaybeTeam): string {
  if (!team) return '**TBD**'
  return isRoleId(team.discord_role_id)
    ? `<@&${team.discord_role_id}>`
    : `**${escapeMarkdown(team.name)}**`
}

/** The roles of the teams that have one. */
export function teamRoleIds(teams: MaybeTeam[]): string[] {
  return [...new Set(teams.map((t) => t?.discord_role_id).filter(isRoleId))]
}

/** `allowed_mentions` that lets exactly these teams' roles be pinged. */
export function rolePings(teams: MaybeTeam[]): { parse: []; roles: string[] } {
  return { parse: [], roles: teamRoleIds(teams) }
}

/** What a match thread tells both teams about, as its own message (an edit never notifies). */
export type MatchPing =
  | { kind: 'created'; url: string; vetoUrl: string; scheduledAt: string | null }
  | { kind: 'scheduled'; scheduledAt: string }
  | { kind: 'unscheduled' }
  | { kind: 'cancelled' }

function matchPingText(ping: MatchPing): string {
  const time = (iso: string) => {
    const unix = Math.floor(Date.parse(iso) / 1000)
    return `<t:${unix}:F> (<t:${unix}:R>)`
  }
  switch (ping.kind) {
    case 'created':
      return (
        `your match is on the site: ${ping.url}\n🗺️ Map veto: ${ping.vetoUrl}\n` +
        (ping.scheduledAt
          ? `🕒 Starts ${time(ping.scheduledAt)}.`
          : '🕒 No time yet. Agree one here, then set it with `/set-time`.')
      )
    case 'scheduled':
      return `your match is set for ${time(ping.scheduledAt)}.`
    case 'unscheduled':
      return 'your match has no set time for now. Agree a new one here, then set it with `/set-time`.'
    case 'cancelled':
      return 'your match was cancelled.'
  }
}

/**
 * The message pinging both teams' roles, or null while neither team has one:
 * the thread already shows the change, so without a ping it would only repeat it.
 */
export function matchPingMessage(teams: [MaybeTeam, MaybeTeam], ping: MatchPing) {
  const allowed_mentions = rolePings(teams)
  if (allowed_mentions.roles.length === 0) return null
  return {
    content: `${teamMention(teams[0])} ${teamMention(teams[1])}, ${matchPingText(ping)}`,
    allowed_mentions,
  }
}
