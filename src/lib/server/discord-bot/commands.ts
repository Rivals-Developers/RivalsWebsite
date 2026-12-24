/**
 * The bot's slash commands as registered with Discord. No imports, so the
 * registration script can load this file on its own. Run
 * `npm run discord:register -- --prod` after changing anything here.
 */

/** Discord's application command option type for a string. */
const STRING_OPTION = 3

/** Which timezone `time` is in. The values are `ZoneCode`s (./central-time.ts). */
const TIMEZONE_OPTION = {
  type: STRING_OPTION,
  name: 'timezone',
  description: 'The timezone of the time you typed (default Central)',
  required: false,
  choices: [
    { name: 'Eastern (ET)', value: 'ET' },
    { name: 'Central (CT)', value: 'CT' },
    { name: 'Mountain (MT)', value: 'MT' },
    { name: 'Pacific (PT)', value: 'PT' },
  ],
} as const

export const LINK_MATCH = {
  name: 'link-match',
  description: 'Link this scheduling thread to its match on the site',
  type: 1,
  // Usable in servers only, not DMs.
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'match',
      description: 'The match this thread is for',
      required: true,
      autocomplete: true,
    },
  ],
} as const

export const SET_TIME = {
  name: 'set-time',
  description:
    'Set this match’s start time (Central by default); staff review times set by players',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'date',
      description: 'The day, e.g. Fri, tomorrow, 11/28 or Nov 28',
      required: true,
      autocomplete: true,
    },
    {
      type: STRING_OPTION,
      name: 'time',
      description: 'e.g. 7pm or 7:30 PM; Central unless you pick a timezone',
      required: true,
      autocomplete: true,
    },
    TIMEZONE_OPTION,
  ],
} as const

/** Discord's application command option type for an integer. */
const INTEGER_OPTION = 4
/** ...and for true or false. */
const BOOLEAN_OPTION = 5

export const CREATE_MATCH = {
  name: 'create-match',
  description: 'Create this thread’s match on the site, with an optional start time',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'opponent',
      description: 'The team you’re playing',
      required: true,
      autocomplete: true,
    },
    {
      type: INTEGER_OPTION,
      name: 'best-of',
      description: 'Series length (default Bo3)',
      required: false,
      choices: [
        { name: 'Bo3', value: 3 },
        { name: 'Bo5', value: 5 },
      ],
    },
    {
      type: STRING_OPTION,
      name: 'date',
      description: 'The day, if agreed: Fri, tomorrow, 11/28 or Nov 28',
      required: false,
      autocomplete: true,
    },
    {
      type: STRING_OPTION,
      name: 'time',
      description: 'If agreed: 7pm or 7:30 PM; Central unless you pick a timezone',
      required: false,
      autocomplete: true,
    },
    TIMEZONE_OPTION,
    {
      type: STRING_OPTION,
      name: 'team',
      description: 'Your team, if you’re on more than one (staff: the other side)',
      required: false,
      autocomplete: true,
    },
    {
      type: BOOLEAN_OPTION,
      name: 'out-of-group',
      description: 'True if this is an out-of-group match (default: a group match)',
      required: false,
    },
  ],
} as const

export const STREAM = {
  name: 'stream',
  description: 'Set the stream link for this thread’s match (Twitch, YouTube or Kick)',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'link',
      description: 'e.g. https://twitch.tv/yourchannel',
      required: true,
    },
  ],
} as const

export const CANCEL_MATCH = {
  name: 'cancel-match',
  description: 'Cancel this thread’s match (players: out-of-group matches only)',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'reason',
      description: 'Why it’s called off, shown in the thread',
      required: false,
      max_length: 200,
    },
  ],
} as const

export const POSTPONE = {
  name: 'postpone',
  description: 'Take this match’s time off until a new one is agreed; it stays on, not cancelled',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'reason',
      description: 'Why it’s on hold, shown in the thread',
      required: false,
      max_length: 200,
    },
  ],
} as const

export const MATCH_DMS = {
  name: 'match-dms',
  description: 'Get (or stop) a DM from the bot on the day of each of your matches',
  type: 1,
  contexts: [0],
  options: [
    {
      type: STRING_OPTION,
      name: 'setting',
      description: 'On to get match-day DMs, off to stop them',
      required: true,
      choices: [
        { name: 'on', value: 'on' },
        { name: 'off', value: 'off' },
      ],
    },
  ],
} as const

export const COMMANDS = [
  CREATE_MATCH,
  SET_TIME,
  POSTPONE,
  STREAM,
  CANCEL_MATCH,
  LINK_MATCH,
  MATCH_DMS,
]
