import { existsSync, readdirSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { agentPortrait } from './agent-portraits.ts'
import { agentIconUrl, rankIconUrlByKey } from './icons.ts'
import { mapArtUrl } from './map-art.ts'
import { parseRank } from './ranks/ranks.ts'

const files = (folder: string) =>
  readdirSync(`src/lib/assets/${folder}`).map((name) => ({
    key: name.replace(/\.\w+$/, ''),
    bytes: statSync(`src/lib/assets/${folder}/${name}`).size,
  }))

describe('icons', () => {
  it('finds agents however their name is written', () => {
    expect(agentIconUrl('Jett')).toMatch(/agents\/jett.*\.webp/)
    expect(agentIconUrl('KAY/O')).toBe(agentIconUrl('kayo'))
    expect(agentIconUrl('KAY/O')).toMatch(/kayo/)
    expect(agentIconUrl('Harbour')).toBe(agentIconUrl('Harbor'))
    expect(agentIconUrl('Harbour')).toMatch(/harbor/)
  })

  it('has no icon for unknown names', () => {
    expect(agentIconUrl('Nobody')).toBeNull()
    expect(agentIconUrl('constructor')).toBeNull()
    expect(agentIconUrl(null)).toBeNull()
    expect(rankIconUrlByKey('Wood_1_Rank')).toBeNull()
    expect(rankIconUrlByKey(null)).toBeNull()
  })

  it('has a portrait for every agent with an icon', () => {
    for (const { key } of files('agents')) {
      expect(agentPortrait(key)?.large, key).toMatch(/portraits\/.*\.avif/)
      expect(agentPortrait(key)?.small, key).toMatch(/portraits-small\/.*\.avif/)
    }
    for (const { key, bytes } of files('portraits')) expect(bytes, key).toBeLessThan(45_000)
    for (const { key, bytes } of files('portraits-small')) expect(bytes, key).toBeLessThan(20_000)
    expect(agentPortrait('KAY/O')?.large).toMatch(/kayo/)
    expect(agentPortrait('Nobody')).toBeNull()
    expect(agentPortrait(null)).toBeNull()
  })

  it('serves compressed art for every map', () => {
    for (const { key, bytes } of files('maps')) {
      expect(mapArtUrl(key), key).toMatch(/maps\/.*\.avif/)
      expect(bytes, key).toBeLessThan(100_000)
    }
    expect(mapArtUrl('Nowhere')).toBeNull()
  })

  it('has an icon for every rank', () => {
    const tiers = [
      'Iron',
      'Bronze',
      'Silver',
      'Gold',
      'Platinum',
      'Diamond',
      'Ascendant',
      'Immortal',
    ]
    const ranks = [...tiers.flatMap((tier) => [1, 2, 3].map((n) => `${tier} ${n}`)), 'Radiant']
    for (const rank of ranks) {
      expect(rankIconUrlByKey(parseRank(rank)?.imageKey), rank).toMatch(/ranks\/.*\.webp/)
    }
  })

  it('serves small files from this site, not full-size originals', () => {
    expect(existsSync('src/lib/assets/agents')).toBe(true)
    for (const { key, bytes } of files('agents')) {
      expect(agentIconUrl(key), key).not.toMatch(/^(https?|data):/)
      expect(bytes, key).toBeLessThan(10_000)
    }
    for (const { key, bytes } of files('ranks')) {
      expect(rankIconUrlByKey(key), key).not.toMatch(/^(https?|data):/)
      expect(bytes, key).toBeLessThan(10_000)
    }
  })
})
