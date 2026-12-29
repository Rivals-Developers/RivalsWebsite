import { readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { agentRole } from './agent-roles'

it('knows the role of every agent the site has a portrait for', () => {
  const files = readdirSync(new URL('./assets/portraits', import.meta.url))
  const agents = files.filter((f) => f.endsWith('.avif')).map((f) => f.replace('.avif', ''))
  expect(agents.length).toBeGreaterThan(25)
  expect(agents.filter((agent) => !agentRole(agent))).toEqual([])
})

it('reads names as they are shown, and has no role for an unknown agent', () => {
  expect(agentRole('KAY/O')).toBe('Initiator')
  expect(agentRole('Omen')).toBe('Controller')
  expect(agentRole('Someone new')).toBeNull()
  expect(agentRole(null)).toBeNull()
})
