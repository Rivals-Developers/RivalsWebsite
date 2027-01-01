import { describe, expect, it } from 'vitest'
import {
  offerPrompt,
  parseScrimButtonId,
  reminderNote,
  requestAnnouncement,
  scrimButtonId,
  stateNote,
  threadName,
  threadState,
  type OfferThreadView,
} from './thread-messages'

const NOW = new Date('2026-12-08T18:00:00Z')
const at = (hours: number) => new Date(+NOW + hours * 3_600_000)
const OFFER_ID = '11111111-2222-3333-4444-555555555555'

const view = (over: Partial<OfferThreadView> = {}): OfferThreadView => ({
  offerId: OFFER_ID,
  state: 'pending',
  proposedAt: at(2),
  note: '',
  mapCount: 2,
  maps: ['Haven', 'Bind'],
  requester: { name: 'Hunter Team', discordIds: ['100'] },
  offerer: { name: 'Sentinels', discordIds: ['200', '201'] },
  url: 'https://rivals.example/scrims',
  ...over,
})

const buttons = (v: OfferThreadView) =>
  (offerPrompt(v).components as Array<{ components: Array<{ label: string; custom_id?: string }> }>)
    .flatMap((row) => row.components)
    .filter((b) => b.custom_id)
    .map((b) => b.label)

describe('threadState', () => {
  it('keeps a pending offer open until its time comes, then expires it', () => {
    expect(threadState('pending', at(1), NOW)).toEqual({ state: 'pending', open: true })
    expect(threadState('pending', at(0), NOW)).toEqual({ state: 'expired', open: false })
  })

  it('keeps a booking open for 6 hours after the start, then finishes it', () => {
    expect(threadState('accepted', at(-5.9), NOW)).toEqual({ state: 'accepted', open: true })
    expect(threadState('accepted', at(-6), NOW)).toEqual({ state: 'finished', open: false })
  })

  it.each(['declined', 'withdrawn', 'cancelled'])('closes a %s offer', (status) => {
    expect(threadState(status, at(3), NOW)).toEqual({ state: status, open: false })
  })
})

describe('scrim button ids', () => {
  it('round-trips every action', () => {
    for (const action of ['accept', 'decline', 'withdraw', 'cancel'] as const)
      expect(parseScrimButtonId(scrimButtonId(action, OFFER_ID))).toEqual({
        action,
        offerId: OFFER_ID,
      })
  })

  it('rejects other buttons and unknown actions', () => {
    expect(parseScrimButtonId(`time:approve:${OFFER_ID}:1`)).toBeNull()
    expect(parseScrimButtonId(`scrim:delete:${OFFER_ID}`)).toBeNull()
    expect(parseScrimButtonId('scrim:accept:not-an-id')).toBeNull()
  })
})

describe('offerPrompt', () => {
  it('offers Accept, Decline and Withdraw only while pending, and Cancel only once booked', () => {
    expect(buttons(view())).toEqual(['Accept', 'Decline', 'Withdraw offer'])
    expect(buttons(view({ state: 'accepted' }))).toEqual(['Cancel scrim'])
    for (const state of ['declined', 'withdrawn', 'cancelled', 'expired', 'finished'] as const)
      expect(buttons(view({ state }))).toEqual([])
  })

  it('mentions both sides so they are pulled into the thread', () => {
    const prompt = offerPrompt(view())
    expect(prompt.content).toContain('<@200> <@201> → <@100>')
    expect(prompt.allowed_mentions.users).toEqual(['200', '201', '100'])
  })

  it('names a side with no linked Discord account instead of pinging it', () => {
    const prompt = offerPrompt(view({ requester: { name: 'Solo Team', discordIds: [] } }))
    expect(prompt.content.split('\n')[0]).toBe('<@200> <@201> → **Solo Team**')
  })

  it('quotes the note with markdown and mentions defused', () => {
    const prompt = offerPrompt(view({ note: '@everyone **gg**\nbring subs' }))
    expect(prompt.content).toContain('> @everyone \\*\\*gg\\*\\*\n> bring subs')
    expect(prompt.allowed_mentions.parse).toEqual([])
  })
})

describe('stateNote', () => {
  it('pings the side each change concerns', () => {
    const users = (state: OfferThreadView['state']) =>
      stateNote(view({ state })).allowed_mentions.users
    expect(users('accepted')).toEqual(['200', '201', '100'])
    expect(users('cancelled')).toEqual(['200', '201', '100'])
    expect(users('expired')).toEqual(['200', '201', '100'])
    expect(users('declined')).toEqual(['200', '201'])
    expect(users('pending')).toEqual(['200', '201'])
    expect(users('withdrawn')).toEqual(['100'])
    expect(users('finished')).toEqual([])
  })
  it('puts the mentions in the text, so the ping actually fires', () => {
    expect(stateNote(view({ state: 'declined' })).content).toMatch(/^<@200> <@201> ❌/)
    expect(stateNote(view({ state: 'withdrawn' })).content).toMatch(/^<@100> ↩️/)
  })
  it('names a side with no linked Discord account without a stray mention', () => {
    const offerer = { name: 'Alex Team', discordIds: [] }
    const note = stateNote(view({ state: 'declined', offerer }))
    expect(note.content.startsWith('❌')).toBe(true)
    expect(note.allowed_mentions.users).toEqual([])
  })
})

it('caps thread names at Discord’s 100 characters', () => {
  const long = { name: 'x'.repeat(120), discordIds: [] }
  expect(threadName({ requester: long, offerer: long })).toHaveLength(100)
})

it('announces a request with a link to the board and no pings', () => {
  const post = requestAnnouncement({
    side: { name: 'Hunter Team', discordIds: ['100'] },
    windowStart: at(1),
    windowEnd: at(4),
    mapCount: 1,
    maps: [],
    note: '',
    url: 'https://rivals.example/scrims',
  })
  expect(post.content).toContain('**Hunter Team** is looking for a scrim')
  expect(post.content).toContain('1 map')
  expect(post.content).not.toContain('<@100>')
  expect(post.allowed_mentions).toEqual({ parse: [] })
})

it('shows both ends of a two-hour offer in Discord', () => {
  expect(offerPrompt(view({ blockCount: 2 })).content).toContain(
    `<t:${+at(2) / 1000}:F> – <t:${+at(4) / 1000}:t>`
  )
})

it.each([1, 2])('preserves a later %i-hour selection through booking', (blockCount) => {
  const pending = view({ proposedAt: at(3), blockCount })
  const booked = { ...pending, state: 'accepted' as const }
  const range = `<t:${+at(3) / 1000}:F> – <t:${+at(3 + blockCount) / 1000}:t>`
  for (const message of [offerPrompt(pending), offerPrompt(booked), stateNote(booked)]) {
    expect(message.content).toContain(range)
  }
  expect(offerPrompt(pending).content).toContain(
    blockCount === 1 ? '1 map' : '2 maps (Haven, Bind)'
  )
  if (blockCount === 1) expect(offerPrompt(pending).content).not.toContain('Haven, Bind')
  expect(buttons(booked)).toEqual(['Cancel scrim'])
})

describe('Call a mod button', () => {
  it('shows on live threads only when a mod role is set up', () => {
    expect(buttons(view({ state: 'pending', modHelp: true }))).toContain('Call a mod')
    expect(buttons(view({ state: 'accepted', modHelp: true }))).toContain('Call a mod')
    expect(buttons(view({ state: 'declined', modHelp: true }))).not.toContain('Call a mod')
    expect(buttons(view({ state: 'pending' }))).not.toContain('Call a mod')
  })
  it('round-trips its button id', () => {
    expect(parseScrimButtonId(scrimButtonId('mod', OFFER_ID))).toEqual({
      action: 'mod',
      offerId: OFFER_ID,
    })
  })
})

describe('team roles', () => {
  const role = '123456789012345678'
  const offerer = { name: 'Sentinels', discordIds: ['200', '201'], roleId: role }

  it('pings a team role in place of its captains, and people on a side without one', () => {
    const prompt = offerPrompt(view({ offerer, state: 'accepted' }))
    expect(prompt.content.split('\n')[0]).toBe(`<@&${role}> → <@100>`)
    expect(prompt.allowed_mentions).toEqual({ parse: [], users: ['100'], roles: [role] })
    expect(reminderNote(view({ offerer })).content).toContain(`<@&${role}> <@100> ⏰`)
  })

  it.each(['pending', 'declined', 'withdrawn', 'expired'] as const)(
    'never pings a role while %s, as that would add the whole team',
    (state) => {
      const team = { discordIds: ['200', '201', '202'], roleId: role }
      const v = view({
        state,
        offerer: { ...offerer, team },
        requester: { name: 'Hunters', discordIds: ['100'], roleId: role, team },
      })
      expect(offerPrompt(v).allowed_mentions).toEqual({ parse: [], users: ['200', '201', '100'] })
      for (const message of [offerPrompt(v), stateNote(v)]) {
        expect(message.content).not.toContain('<@&')
        expect(message.allowed_mentions.roles).toBeUndefined()
        expect(message.allowed_mentions.users).not.toContain('202')
      }
    }
  )

  it('books with the whole team’s role even when one player made the offer', () => {
    const solo = { name: 'Sentinels', discordIds: ['200'], team: { discordIds: [], roleId: role } }
    const v = view({ offerer: solo })
    const booked = { ...v, state: 'accepted' as const }
    for (const message of [offerPrompt(booked), stateNote(booked)])
      expect(message.allowed_mentions).toEqual({ parse: [], users: ['100'], roles: [role] })
    expect(offerPrompt(v).allowed_mentions).toEqual({ parse: [], users: ['200', '100'] })
    expect(stateNote({ ...v, state: 'declined' }).allowed_mentions.users).toEqual(['200'])
  })

  it('pings the role again when a booking is cancelled', () => {
    expect(stateNote(view({ offerer, state: 'cancelled' })).allowed_mentions.roles).toEqual([role])
  })
})

describe('reminderNote', () => {
  it('pings both sides with the start time', () => {
    const note = reminderNote(view({ state: 'accepted' }))
    expect(note.content).toContain('<@200> <@201> <@100>')
    expect(note.content).toContain(`<t:${+at(2) / 1000}:R>`)
    expect(note.allowed_mentions).toEqual({ parse: [], users: ['200', '201', '100'] })
  })
})
