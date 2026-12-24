import { error } from '@sveltejs/kit'

import { finishedVetoActions, type VetoRun } from '#lib/matches/veto.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'

type VetoMetadataVersion = {
  metadata: Record<string, unknown> | null
  revision: number | null
}
type WritableVeto = VetoMetadataVersion & { run: VetoRun | null }

export async function loadMatchVetoMetadata(
  matchId: string,
  failureMessage: string
): Promise<WritableVeto | null> {
  const result = await supabaseAdmin
    .from('matches')
    .select('metadata, veto_run, veto_revision')
    .eq('id', matchId)
    .maybeSingle()
  // Reports and Discord imports also work before the live veto columns are installed.
  if (result.error?.code === '42703') {
    const legacy = await supabaseAdmin
      .from('matches')
      .select('metadata')
      .eq('id', matchId)
      .maybeSingle()
    if (legacy.error) throw error(500, failureMessage)
    return legacy.data ? { metadata: legacy.data.metadata, revision: null, run: null } : null
  }
  if (result.error) throw error(500, failureMessage)
  if (!result.data) return null
  return {
    metadata: result.data.metadata,
    revision: result.data.veto_revision,
    run: result.data.veto_run,
  }
}

/** Check the live run before accepting a captain's replacement log. */
export async function loadWritableMatchVeto(matchId: string): Promise<WritableVeto> {
  const failureMessage = 'Failed to load the match for the veto'
  const current = await loadMatchVetoMetadata(matchId, failureMessage)
  if (!current) throw error(500, failureMessage)
  if (finishedVetoActions(current.run))
    throw error(409, 'The site veto is complete. Submit the results without a veto log.')
  return current
}

/** Compare both fields so concurrent veto and metadata edits cannot be overwritten. */
export async function writeMatchVetoMetadata(
  matchId: string,
  current: VetoMetadataVersion,
  lines: string[],
  retireRun = false
) {
  let write = supabaseAdmin
    .from('matches')
    .update({
      metadata: { ...(current.metadata ?? {}), map_vetoes: lines },
      ...(retireRun ? { veto_run: null } : {}),
    })
    .eq('id', matchId)
  write =
    current.metadata === null
      ? write.is('metadata', null)
      : write.eq('metadata', JSON.stringify(current.metadata))
  if (current.revision !== null) write = write.eq('veto_revision', current.revision)
  const { data, error: failure } = await write.select('id').maybeSingle()
  if (failure?.code === 'RV001') return false
  if (failure) throw error(500, 'Failed to save the veto')
  return data !== null
}

export async function saveMatchVeto(matchId: string, current: WritableVeto, vetoLines: string[]) {
  if (!(await writeMatchVetoMetadata(matchId, current, vetoLines, current.run !== null)))
    throw error(409, 'The veto changed. Refresh and try again.')
}
