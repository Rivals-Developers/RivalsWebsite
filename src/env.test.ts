import { expect, it } from 'vitest'
import { DISCORD_CHANNELS, DISCORD_ROLES } from '#lib/server/discord/config.ts'
import { variables } from './env'

it('declares every Discord variable, with and without the prefix', () => {
  const names = [
    'DISCORD_DRY_RUN',
    ...Object.values(DISCORD_CHANNELS),
    ...Object.values(DISCORD_ROLES).map((role) => role.env),
  ].flatMap((name) => [name, name.replace(/^DISCORD_/, '')])
  expect(names.filter((name) => !(name in variables))).toEqual([])
})
