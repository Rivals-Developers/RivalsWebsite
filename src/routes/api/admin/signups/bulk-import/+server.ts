import { error, type RequestHandler } from '@sveltejs/kit'

import { requireAdmin } from '#lib/server/auth/profile.ts'
import { supabaseAdmin } from '#lib/supabase/admin.ts'
import { enforceRateLimit } from '#lib/server/rate-limit.ts'
import { lookupSignupRank } from '#lib/server/riot/henrik.ts'
import { linkedPuuidsFor, loadAltAccounts } from '#lib/server/players/riot-accounts.ts'
import { addAltsForSignups } from '#lib/server/signups/alts.ts'
import { pickSignupAccount } from '#lib/server/signups/rank-account.ts'
import { withSignupRiotIds } from '#lib/server/signups/riot-ids.ts'
import { checkSignupGames, gamesAccountsFor } from '#lib/server/signups/comp-games.ts'
import {
  MAX_BULK_ROWS,
  runBulkImport,
  type BulkImportDeps,
  type BulkSignupRow,
  type SignupPatch,
} from '#lib/server/signups/bulk-import.ts'
import { loadPerformanceForPlayers, loadScoringContext } from '#lib/server/signups/performance.ts'
import { rescoreSeasonSignups } from '#lib/server/signups/rescore.ts'
import type { PerformanceScale } from '#lib/signups/formula.ts'
import { inBackground } from '#lib/server/discord/announce.ts'
import { syncRatingsList } from '#lib/server/discord/ratings.ts'

/**
 * Fill current and peak ranks for many signups.
 *
 * One call works through the filtered list from `cursor` until its time budget
 * or the HenrikDev rate limit stops it, then returns `nextCursor`; the admin
 * page keeps calling until that is null. The HenrikDev client paces every
 * request, so a list of any size finishes without tripping the API's limit —
 * it just takes a few minutes for a few hundred players.
 *
 * The response is newline-delimited JSON so the page can show each row as it
 * finishes instead of waiting out the whole call: `start` and `row` lines as
 * the run goes, then one `done` line (or `error` if the run itself broke).
 */
export const POST: RequestHandler = async ({ locals, request }) => {
  const admin = await requireAdmin(locals.user)
  const body = await request.json().catch(() => ({}))

  const overwrite = body.overwrite === true
  const skipManual = body.skipManual === true
  const status = typeof body.status === 'string' && body.status ? body.status : 'pending'
  const seasonId = typeof body.seasonId === 'string' ? body.seasonId : null
  const cursor = Number.isInteger(body.cursor) && body.cursor > 0 ? (body.cursor as number) : 0

  // Only a fresh run counts: continuation calls are one run split across
  // requests, and a few hundred players need a dozen or more of them.
  if (cursor === 0) {
    await enforceRateLimit(`signups:bulk:${admin.id}`, {
      limit: 6,
      windowMs: 10 * 60_000,
      message: 'Too many bulk imports. Wait a few minutes before running another.',
    })
  }

  // A stable order, so a cursor means the same row from one call to the next.
  let query = supabaseAdmin
    .from('player_signups')
    .select(
      'id, profile_id, season_id, tracker_links, current_rank, peak_rank, computed_value, v26_comp_games, alt_check, manual_adjustment, manual_value_override'
    )
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(MAX_BULK_ROWS)

  if (status !== 'all') query = query.eq('status', status)
  if (seasonId === '__none__') query = query.is('season_id', null)
  else if (seasonId) query = query.eq('season_id', seasonId)

  const { data, error: listError } = await query
  if (listError) {
    console.error('Failed to load signups for bulk import:', listError)
    throw error(500, 'Failed to load signups')
  }

  const total = data?.length ?? 0
  const signups = await withSignupRiotIds((data ?? []).slice(cursor))
  // Signups saved before their tracker links became alts catch up here, ahead of
  // loading the alts so this run compares them too.
  const altFailures = cursor === 0 ? await addAltsForSignups(signups) : []
  const [performance, puuids, gamesAccounts, alts] = await Promise.all([
    loadPerformanceForPlayers(signups.map((s) => s.profile_id)),
    linkedPuuidsFor(signups.map((s) => s.profile_id)),
    gamesAccountsFor(signups),
    loadAltAccounts(signups.map((s) => s.profile_id)),
  ])
  // Each season's scale, built from its signups as they stand before this call.
  const seasonIds = [...new Set(signups.map((s) => s.season_id).filter((id): id is string => !!id))]
  const contexts = new Map(
    await Promise.all(seasonIds.map(async (id) => [id, await loadScoringContext(id)] as const))
  )
  const scales = new Map<string, PerformanceScale | null>(
    [...contexts].map(([id, ctx]) => [id, ctx.scale])
  )
  const rows: BulkSignupRow[] = signups.map((s) => ({
    id: s.id,
    display_name: s.display_name,
    riot_tag: s.riot_tag,
    current_rank: s.current_rank,
    peak_rank: s.peak_rank,
    computed_value: s.computed_value,
    puuid: puuids.get(s.profile_id) ?? null,
    performance: performance.get(s.profile_id) ?? null,
    scale: (s.season_id && scales.get(s.season_id)) || null,
    v26_comp_games: s.v26_comp_games,
    accounts: gamesAccounts.get(s.profile_id) ?? [],
    alts: alts.get(s.profile_id) ?? [],
    alt_check: s.alt_check,
    manual: s.manual_value_override != null || Number(s.manual_adjustment ?? 0) !== 0,
    locked: (s.season_id && contexts.get(s.season_id)?.locked) || false,
  }))
  const deps: BulkImportDeps = {
    async lookupRiot(target, opts) {
      const { lookup, check } = await pickSignupAccount(target, target.alts, (account) =>
        lookupSignupRank(account, opts)
      )
      const currentRank = lookup.rank?.actPeakRank ?? null
      const peakRank = lookup.rank?.peakRank ?? null
      if (!check && !currentRank && !peakRank) return null
      return { currentRank, peakRank, altCheck: check }
    },

    checkGames: (row, opts) => checkSignupGames(row.id, row.accounts, opts),

    async save(signupId: string, patch: SignupPatch) {
      const { error: updateError } = await supabaseAdmin
        .from('player_signups')
        .update(patch)
        .eq('id', signupId)
      if (updateError) throw new Error(updateError.message)
    },

    now: () => Date.now(),
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (line: unknown) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`))
      // Rows here are relative to this call; the page adds the cursor.
      send({ type: 'begin', total, cursor })

      const altRows = altFailures.map(({ signupId, riotId, reason, notFound }) => ({
        id: `alt:${signupId}:${riotId}`,
        name: riotId,
        outcome: 'failed' as const,
        detail: notFound
          ? `Not added as an alt. ${reason} Skipped from now on until the player edits their links.`
          : `Not added as an alt. ${reason}`,
      }))
      for (const row of altRows) send({ type: 'alt', row })

      try {
        const report = await runBulkImport(rows, deps, {
          overwrite,
          skipManual,
          onProgress: (event) => send(event),
        })
        report.failed += altRows.length
        // New ranks move the season's scale, so every score there is redone.
        if (report.updated > 0) {
          for (const id of seasonIds) await rescoreSeasonSignups(id)
        }
        // New ranks re-rate approved players too, so #ratings catches up.
        if (report.processed > 0) inBackground('ratings list', syncRatingsList)
        send({
          type: 'done',
          total,
          nextCursor: report.stoppedEarly ? cursor + report.processed : null,
          // The rows already went out one by one.
          report: { ...report, rows: [] },
        })
      } catch (err) {
        console.error('Bulk import failed:', err)
        send({ type: 'error', message: err instanceof Error ? err.message : 'Bulk import failed' })
      } finally {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      // Ask proxies not to hold the lines back until the end.
      'X-Accel-Buffering': 'no',
    },
  })
}
