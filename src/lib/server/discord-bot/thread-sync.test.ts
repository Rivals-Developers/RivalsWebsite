import { beforeEach, expect, it, vi } from 'vitest'
import { clearPreviousPairingVeto } from './thread-sync'

const { loadVetoImportState, updateImportedVeto } = vi.hoisted(() => ({
  loadVetoImportState: vi.fn(),
  updateImportedVeto: vi.fn(),
}))
vi.mock('#lib/server/matches/veto.ts', () => ({ loadVetoImportState, updateImportedVeto }))

const lines = ['Alpha bans Haven']
const imported = { source: 'legacy', lines, metadata: { map_vetoes: lines }, revision: 3 }
const newer = { ...imported, metadata: { ...imported.metadata, note: 'Keep this' }, revision: 4 }

beforeEach(() => {
  loadVetoImportState.mockReset()
  updateImportedVeto.mockReset()
})

it('retries clearing the old pairing log after an unrelated edit', async () => {
  loadVetoImportState.mockResolvedValueOnce(imported).mockResolvedValueOnce(newer)
  updateImportedVeto.mockResolvedValueOnce(false).mockResolvedValueOnce(true)

  await clearPreviousPairingVeto('match', lines)

  expect(updateImportedVeto.mock.calls).toEqual([
    ['match', imported, []],
    ['match', newer, []],
  ])
})

it.each([
  { ...newer, source: 'site' },
  { ...newer, lines: ['Alpha bans Bind'] },
])('preserves a veto replaced during cleanup', async (replacement) => {
  loadVetoImportState.mockResolvedValueOnce(imported).mockResolvedValueOnce(replacement)
  updateImportedVeto.mockResolvedValueOnce(false)

  await clearPreviousPairingVeto('match', lines)

  expect(updateImportedVeto).toHaveBeenCalledOnce()
})

it('stops the pairing sync when the previous log still could not be cleared', async () => {
  loadVetoImportState.mockResolvedValueOnce(imported).mockResolvedValueOnce(newer)
  updateImportedVeto.mockResolvedValue(false)

  await expect(clearPreviousPairingVeto('match', lines)).rejects.toThrow('next sync')
})
