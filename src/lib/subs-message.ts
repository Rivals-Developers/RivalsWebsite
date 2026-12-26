/**
 * The DM a player gets when a captain wants to sign them. The server fills it in with Discord's formatting and the
 * page with plain text, so the preview always matches what is sent.
 */
export const subRequestText = (parts: {
  captain: string
  team: string
  replyTo: string
  teamUrl: string
  availabilityUrl: string
}): string =>
  [
    `${parts.captain} wants to sign you to ${parts.team} as their substitute.`,
    `If you’re interested, message ${parts.replyTo}.`,
    `Team: ${parts.teamUrl}`,
    `Not looking for a team any more? Take yourself off the list at ${parts.availabilityUrl}`,
  ].join('\n')

/** Opens the sub finder on the player's own listing. */
export const AVAILABILITY_PATH = '/subs?tab=available'
