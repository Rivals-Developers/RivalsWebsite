import { supabaseAdmin } from '#lib/supabase/admin.ts'

/**
 * Give a stat batch these rows in place of any it had, and update its counts.
 * One transaction: a failure leaves the batch and its rows as they were.
 * `newBatch` creates the batch as part of it; `metadata` is merged into the
 * batch's own.
 */
export async function replaceBatchStats(options: {
  batchId: string
  rows: Record<string, unknown>[]
  /** Stamped on the batch as its approval. Left out, the batch keeps its own. */
  approved?: { by: string; at: string }
  metadata?: Record<string, unknown>
  newBatch?: Record<string, unknown>
}): Promise<void> {
  const { error } = await supabaseAdmin.rpc('replace_batch_stats', {
    p_batch_id: options.batchId,
    p_rows: options.rows,
    p_approved_by: options.approved?.by ?? null,
    p_approved_at: options.approved?.at ?? null,
    p_metadata: options.metadata ?? {},
    p_new_batch: options.newBatch ?? null,
  })
  if (error) throw new Error(`Failed to save the batch's stats: ${error.message}`)
}
