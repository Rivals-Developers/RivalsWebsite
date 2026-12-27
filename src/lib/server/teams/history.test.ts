import { describe, expect, it, vi } from 'vitest'

vi.mock('#lib/supabase/admin.ts', () => ({
  supabaseAdmin: {
    storage: {
      from: () => ({
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path}` } }),
      }),
    },
  },
}))

import { buildTeamHistory, lineageOf, type IdentityChangeRow, type LineageTeamRow } from './history'

const team = (id: string, name: string, extra: Partial<LineageTeamRow> = {}): LineageTeamRow => ({
  id,
  name,
  tag: null,
  logo_path: null,
  approval_status: 'approved',
  season: { name: `Season ${id}` },
  ...extra,
})

const change = (id: number, extra: Partial<IdentityChangeRow> = {}): IdentityChangeRow => ({
  id,
  team_id: '5',
  field: 'name',
  old_value: 'Old',
  new_value: 'New',
  hidden: false,
  changed_at: `2026-12-0${id}T00:00:00Z`,
  ...extra,
})

describe('lineageOf', () => {
  const links = [
    { id: '4', continues_team_id: '3' },
    { id: '5', continues_team_id: '4' },
  ]

  it('finds the whole line from any season, oldest first', () => {
    for (const id of ['3', '4', '5']) expect(lineageOf(id, links)).toEqual(['3', '4', '5'])
  })

  it('is just the team itself for a new team', () => {
    expect(lineageOf('9', links)).toEqual(['9'])
  })

  it('stops on a loop', () => {
    const loop = [...links, { id: '3', continues_team_id: '5' }]
    expect(lineageOf('4', loop).toSorted()).toEqual(['3', '4', '5'])
  })
})

describe('buildTeamHistory', () => {
  it('collects former names across seasons, newest first, without the current one', () => {
    const history = buildTeamHistory(
      '5',
      ['4', '5'],
      [team('4', 'Embers'), team('5', 'Phoenix')],
      [
        change(1, { team_id: '4', old_value: 'Sparks', new_value: 'Embers' }),
        change(2, { old_value: 'Ashes', new_value: 'phoenix' }),
        change(3, { old_value: 'phoenix', new_value: 'Phoenix' }),
      ],
      false
    )
    expect(history.formerNames).toEqual(['Ashes', 'Embers', 'Sparks'])
    expect(history.changes.map((c) => [c.id, c.season])).toEqual([
      [3, null],
      [2, null],
      [1, 'Season 4'],
    ])
    expect(history.seasons.map((s) => s.id)).toEqual(['5', '4'])
  })

  it("does not call a later season's name a former name", () => {
    const history = buildTeamHistory(
      '4',
      ['4', '5'],
      [team('4', 'Embers'), team('5', 'Phoenix')],
      [change(1)],
      false
    )
    expect(history.formerNames).toEqual([])
    expect(history.changes).toEqual([])
    expect(history.seasons).toHaveLength(2)
  })

  it('shows hidden changes to admins only, and never as a former name', () => {
    const args = ['5', ['5'], [team('5', 'New')], [change(1, { hidden: true })]] as const
    const asPlayer = buildTeamHistory(args[0], [...args[1]], [...args[2]], [...args[3]], false)
    const asAdmin = buildTeamHistory(args[0], [...args[1]], [...args[2]], [...args[3]], true)
    expect(asPlayer.changes).toEqual([])
    expect(asAdmin.changes).toHaveLength(1)
    expect(asAdmin.formerNames).toEqual([])
  })

  it('leaves removed teams out for everyone but admins', () => {
    const teams = [team('4', 'Embers', { approval_status: 'disabled' }), team('5', 'Phoenix')]
    expect(buildTeamHistory('5', ['4', '5'], teams, [], false).seasons).toEqual([])
    expect(buildTeamHistory('5', ['4', '5'], teams, [], true).seasons).toHaveLength(2)
  })

  it('turns logo paths into URLs', () => {
    const logo = change(1, { field: 'logo', old_value: null, new_value: 'admin/new.webp' })
    const [shown] = buildTeamHistory('5', ['5'], [team('5', 'New')], [logo], false).changes
    expect(shown).toMatchObject({ from: null, to: 'https://cdn.test/admin/new.webp' })
  })
})
