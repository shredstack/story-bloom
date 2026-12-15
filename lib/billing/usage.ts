/**
 * Server-only wrappers around the `reserve_usage` / `finish_usage` RPCs.
 *
 * Both functions are executable by the service role only, so these always use
 * the service-role client. Callers must have verified the user with
 * auth.getUser() first. Decision logic lives in ./reservation (pure).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { limitsFor, type EnforcementMode, type UsageFeature } from './plans'
import { parseReserveResult, type ReserveResult } from './reservation'

export interface ReserveUsageInput {
  userId: string
  feature: UsageFeature
  requestId: string
  childId: string | null
  mode: EnforcementMode
}

/**
 * Returns the parsed reservation, or null when the ledger can't be reached
 * (missing env, missing function before the migration lands, network). The
 * caller decides whether null means fail open or closed (see decideReservation).
 */
export async function reserveUsage(
  input: ReserveUsageInput,
  client?: SupabaseClient
): Promise<ReserveResult | null> {
  try {
    const { data, error } = await (client ?? createServiceClient()).rpc('reserve_usage', {
      p_user_id: input.userId,
      p_feature: input.feature,
      p_request_id: input.requestId,
      p_child_id: input.childId,
      p_limits: limitsFor(input.feature, input.mode),
    })
    if (error) {
      console.error('reserve_usage failed:', error)
      return null
    }
    const parsed = parseReserveResult(data)
    if (!parsed) console.error('reserve_usage returned an unexpected payload:', data)
    return parsed
  } catch (err) {
    console.error('reserve_usage threw:', err)
    return null
  }
}

/**
 * Marks a reservation succeeded or failed. Never throws: losing a telemetry
 * write must not turn a delivered story into an error for the parent.
 */
export async function finishUsage(
  usageId: string | null,
  status: 'succeeded' | 'failed',
  storyId: string | null,
  meta: Record<string, unknown>,
  client?: SupabaseClient
): Promise<void> {
  if (!usageId) return
  try {
    const { error } = await (client ?? createServiceClient()).rpc('finish_usage', {
      p_id: usageId,
      p_status: status,
      p_story_id: storyId,
      p_meta: meta,
    })
    if (error) console.error('finish_usage failed:', error)
  } catch (err) {
    console.error('finish_usage threw:', err)
  }
}
