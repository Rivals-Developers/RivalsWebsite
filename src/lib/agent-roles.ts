// What each agent plays. Add new agents here along with their portrait; a test checks for gaps.
import { normalizeAgentKey } from '#lib/icons.ts'
import type { Role } from '#lib/subs.ts'

type AgentRole = Exclude<Role, 'Flex'>

const AGENTS: Record<AgentRole, string[]> = {
  Duelist: ['hush', 'iso', 'jett', 'neon', 'phoenix', 'raze', 'reyna', 'waylay', 'yoru'],
  Initiator: ['breach', 'fade', 'gekko', 'kayo', 'skye', 'sova', 'tejo'],
  Controller: ['astra', 'brimstone', 'clove', 'harbor', 'miks', 'omen', 'viper'],
  Sentinel: ['chamber', 'cypher', 'deadlock', 'killjoy', 'sage', 'veto', 'vyse'],
}
const roles = new Map(
  Object.entries(AGENTS).flatMap(([role, agents]) => agents.map((a) => [a, role as AgentRole]))
)

/** An agent's role, or null if there is no agent or it is unknown. */
export const agentRole = (agent: string | null): AgentRole | null =>
  roles.get(normalizeAgentKey(agent ?? '')) ?? null
