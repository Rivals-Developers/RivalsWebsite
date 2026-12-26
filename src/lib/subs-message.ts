/**
 * The DM a sub gets. The server fills it in with Discord's formatting and the
 * page with plain text, so the preview always matches what is sent.
 */
export const subRequestText = (parts: {
  captain: string
  team: string
  opponent: string
  when: string | null
  replyTo: string
  matchUrl: string
  availabilityUrl: string
}): string =>
  [
    `${parts.captain} is looking for a sub for ${parts.team} against ${parts.opponent} on ${parts.when}.`,
    `If you can play, message ${parts.replyTo}.`,
    `Match: ${parts.matchUrl}`,
    `Not available any more? Turn it off at ${parts.availabilityUrl}`,
  ].join('\n')

/** Opens the sub finder on the player's own availability. */
export const AVAILABILITY_PATH = '/subs?tab=available'
