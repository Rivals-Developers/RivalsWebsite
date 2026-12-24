import { describe, expect, it, vi } from 'vitest'

vi.mock('$env/dynamic/private', () => ({ env: {} }))

import {
  clearReview,
  matchCreatedMessage,
  matchPostponedMessage,
  matchReviewButtonId,
  parseReviewButtonId,
  parseStreamLink,
  pickMatchTeams,
  reviewLabel,
  timeReviewButtonId,
  timeSetForReviewMessage,
} from './review'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const SEN = { id: 'a', name: 'Sentinels' }
const C9 = { id: 'b', name: 'Cloud9' }
const NRG = { id: 'c', name: 'NRG' }

describe('review buttons', () => {
  it('round-trips a match review id', () => {
    expect(parseReviewButtonId(matchReviewButtonId('reject', ID))).toEqual({
      kind: 'match',
      action: 'reject',
      matchId: ID,
    })
  })

  it('round-trips a time review id, with and without a previous time', () => {
    expect(parseReviewButtonId(timeReviewButtonId('reject', ID, 1764374400, 1764288000))).toEqual({
      kind: 'time',
      action: 'reject',
      matchId: ID,
      unix: 1764374400,
      previousUnix: 1764288000,
    })
    expect(parseReviewButtonId(timeReviewButtonId('approve', ID, 1764374400, null))).toMatchObject({
      previousUnix: null,
    })
  })

  it('round-trips a postponement (no new time) review id', () => {
    expect(parseReviewButtonId(timeReviewButtonId('reject', ID, 0, 1764288000))).toEqual({
      kind: 'time',
      action: 'reject',
      matchId: ID,
      unix: 0,
      previousUnix: 1764288000,
    })
  })

  it('keeps ids inside Discord’s 100-character limit', () => {
    expect(timeReviewButtonId('approve', ID, 99999999999, 99999999999).length).toBeLessThan(100)
  })

  it('rejects other ids', () => {
    expect(parseReviewButtonId('veto:keep:abc')).toBeNull()
    expect(parseReviewButtonId('rv:match:approve:not-a-uuid')).toBeNull()
  })
})

describe('clearReview', () => {
  const both = {
    match: { by: '1', at: 'x' },
    time: { by: '1', at: 'x', from: null, to: 'y' },
  }
  it('clears one part and keeps the other', () => {
    expect(clearReview(both, 'match')).toEqual({ time: both.time })
  })
  it('is null once nothing is left', () => {
    expect(clearReview({ match: both.match }, 'match')).toBeNull()
    expect(clearReview(both, 'all')).toBeNull()
    expect(clearReview(null, 'time')).toBeNull()
  })
  it('labels what is waiting', () => {
    expect(reviewLabel(both)).toBe('New match and time need review')
    expect(reviewLabel({ time: both.time })).toBe('Time change needs review')
    expect(reviewLabel(null)).toBeNull()
  })
})

describe('pickMatchTeams', () => {
  it('puts a player’s own team against the opponent', () => {
    expect(pickMatchTeams({ isStaff: false, ownTeams: [SEN], team: null, opponent: C9 })).toEqual({
      ok: true,
      teamA: SEN,
      teamB: C9,
    })
  })

  it('refuses a player who isn’t rostered', () => {
    const res = pickMatchTeams({ isStaff: false, ownTeams: [], team: null, opponent: C9 })
    expect(res.ok).toBe(false)
  })

  it('refuses a player naming a team they aren’t on', () => {
    const res = pickMatchTeams({ isStaff: false, ownTeams: [SEN], team: NRG, opponent: C9 })
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining('NRG') })
  })

  it('needs both teams from staff who aren’t rostered', () => {
    expect(pickMatchTeams({ isStaff: true, ownTeams: [], team: null, opponent: C9 }).ok).toBe(false)
    expect(pickMatchTeams({ isStaff: true, ownTeams: [], team: NRG, opponent: C9 })).toMatchObject({
      ok: true,
      teamA: NRG,
    })
  })

  it('asks a player on two teams which one, unless one is the opponent', () => {
    expect(
      pickMatchTeams({ isStaff: false, ownTeams: [SEN, NRG], team: null, opponent: C9 }).ok
    ).toBe(false)
    expect(
      pickMatchTeams({ isStaff: false, ownTeams: [SEN, C9], team: null, opponent: C9 })
    ).toMatchObject({ ok: true, teamA: SEN })
  })

  it('refuses a team playing itself', () => {
    expect(pickMatchTeams({ isStaff: false, ownTeams: [C9], team: null, opponent: C9 }).ok).toBe(
      false
    )
  })
})

describe('parseStreamLink', () => {
  it('reads Twitch, Kick and YouTube links', () => {
    expect(parseStreamLink('twitch.tv/SomeCaster')).toEqual({
      platform: 'twitch',
      url: 'https://twitch.tv/somecaster',
    })
    expect(parseStreamLink('<https://kick.com/caster>')).toEqual({
      platform: 'kick',
      url: 'https://kick.com/caster',
    })
    expect(parseStreamLink('https://www.youtube.com/@rivals/live')?.platform).toBe('youtube')
    expect(parseStreamLink('youtu.be/abc123')?.url).toBe('https://youtu.be/abc123')
  })

  it('rejects anything else', () => {
    expect(parseStreamLink('https://example.com/stream')).toBeNull()
    expect(parseStreamLink('watch my stream')).toBeNull()
  })
})

describe('messages', () => {
  it('gives a player’s new match review buttons and its veto link', () => {
    const msg = matchCreatedMessage({
      pairing: 'Sentinels vs Cloud9',
      bestOf: 3,
      outOfGroup: true,
      matchId: ID,
      matchUrl: 'https://x/matches/1',
      vetoUrl: 'https://x/matches/1#veto',
      unix: null,
      creatorId: '42',
      needsReview: true,
    })
    expect(msg.content).toContain('https://x/matches/1#veto')
    expect(msg.content).toContain('/set-time')
    expect(msg.content).toContain('(Bo3, out of group)')
    expect(JSON.stringify(msg.components)).toContain(matchReviewButtonId('approve', ID))
    expect(msg.allowed_mentions.parse).toEqual([])
  })

  it('gives staff’s new match no buttons', () => {
    const msg = matchCreatedMessage({
      pairing: 'A vs B',
      bestOf: 5,
      outOfGroup: false,
      matchId: ID,
      matchUrl: 'u',
      vetoUrl: 'v',
      unix: 1764374400,
      creatorId: null,
      needsReview: false,
    })
    expect(msg.components).toEqual([])
    expect(msg.content).toContain('<t:1764374400:F>')
    expect(msg.content).toContain('(Bo5) created')
  })

  it('offers to clear a first time, or revert a moved one', () => {
    const first = timeSetForReviewMessage({
      pairing: 'A vs B',
      matchId: ID,
      unix: 1764374400,
      previousUnix: null,
      setterId: '1',
    })
    expect(JSON.stringify(first.components)).toContain('Reject & clear')
    const moved = timeSetForReviewMessage({
      pairing: 'A vs B',
      matchId: ID,
      unix: 1764374400,
      previousUnix: 1764288000,
      setterId: '1',
    })
    expect(moved.content).toContain('was <t:1764288000:F>')
    expect(JSON.stringify(moved.components)).toContain('Reject & revert')
  })
})

describe('matchPostponedMessage', () => {
  const base = {
    pairing: 'Sentinels vs Cloud9',
    matchId: ID,
    previousUnix: 1764288000,
    postponerId: '42',
    reason: 'Roster issues',
  }

  it('posts staff postponements without review buttons', () => {
    const msg = matchPostponedMessage({ ...base, review: false })
    expect(msg.content).toContain('postponed by <@42>')
    expect(msg.content).toContain('<t:1764288000:F>')
    expect(msg.content).toContain('Reason: Roster issues')
    expect(msg.content).toContain('/set-time')
    expect(msg.components).toEqual([])
  })

  it('gives staff buttons to keep or undo a player’s postponement', () => {
    const msg = matchPostponedMessage({ ...base, reason: '', review: true })
    expect(msg.content).not.toContain('Reason:')
    const ids = (
      msg.components as Array<{ components: Array<{ custom_id: string }> }>
    )[0]!.components.map((c) => parseReviewButtonId(c.custom_id))
    expect(ids).toMatchObject([
      { action: 'approve', unix: 0, previousUnix: 1764288000 },
      { action: 'reject', unix: 0, previousUnix: 1764288000 },
    ])
  })
})
