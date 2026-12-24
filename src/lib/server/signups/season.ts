import { supabaseAdmin } from '#lib/supabase/admin.ts'

export type SignupSeason = {
  id: string
  code: string
  name: string
  /** When the team calculator opens to players; null keeps it closed. */
  calculator_opens_at: string | null
}

/** Whether the team calculator is open to players for this season right now. */
export function isCalculatorOpen(season: SignupSeason | null, now = Date.now()): boolean {
  if (!season?.calculator_opens_at) return false
  const opensAt = new Date(season.calculator_opens_at).getTime()
  return Number.isFinite(opensAt) && opensAt <= now
}

/**
 * The season new signups are recorded against.
 *
 * A season explicitly flagged `signups_open` wins, so the next season's
 * registration can run while another event is still the active season.
 * Without one, the active season is used — but only a Rivals event, since an
 * external event takes its signups elsewhere and must never collect them here.
 */
export async function loadSignupSeason(): Promise<SignupSeason | null> {
  const { data: open } = await supabaseAdmin
    .from('seasons')
    .select('id, code, name, calculator_opens_at')
    .eq('signups_open', true)
    .maybeSingle()
  if (open) return open

  const { data: active } = await supabaseAdmin
    .from('seasons')
    .select('id, code, name, kind, calculator_opens_at')
    .eq('is_active', true)
    .maybeSingle()
  if (!active || active.kind === 'external') return null

  return {
    id: active.id,
    code: active.code,
    name: active.name,
    calculator_opens_at: active.calculator_opens_at,
  }
}
