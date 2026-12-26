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
  const { data } = await supabaseAdmin
    .from('seasons')
    .select('id, code, name, kind, signups_open, is_active, calculator_opens_at')
    .or('signups_open.eq.true,is_active.eq.true')

  const active = (data ?? []).filter((s) => s.is_active && s.kind !== 'external')
  const season = data?.find((s) => s.signups_open) ?? (active.length === 1 ? active[0] : null)
  if (!season) return null

  return {
    id: season.id,
    code: season.code,
    name: season.name,
    calculator_opens_at: season.calculator_opens_at,
  }
}
