/**
 * Server-only wrappers around the `reserve_usage` / `finish_usage` RPCs.
 *
 * Both functions are executable by the service role only, so these always use
 * the service-role client. Callers must have verified the user with
 * auth.getUser() first. Decision logic lives in ./reservation (pure).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServiceClient } from '@/lib/supabase/service'
import { reasonForReservationBlock } from './access'
import { limitsFor, type EnforcementMode, type UsageFeature } from './plans'
import {
  decideReservation,
  parseReserveResult,
  reservationErrorResponse,
  type ReserveResult,
} from './reservation'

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

export type CountedGameFeature = 'pet_portrait' | 'scavenger_verify'

export type CountedSlot =
  /** Proceed. `usageId` is null when the ledger was unreachable (off/shadow fail open). */
  | { ok: true; usageId: string | null }
  /** Send this response instead (402 over a free-tier cap under `on`, 503 ledger down under `on`). */
  | { ok: false; response: Response }

/**
 * Reserves one unit of a free-tier-capped game action (D3) with a fresh,
 * server-generated request id. Same decision rules as story generation
 * (decideReservation): `on` blocks over the cap with 402; `shadow` records the
 * row with meta.would_block and logs; `off` just records. Call it AFTER
 * requireAccess (which handles locked accounts) and BEFORE the AI call; pair
 * it with finishUsage(usageId, …).
 */
export async function reserveCountedGameAction(input: {
  userId: string
  feature: CountedGameFeature
  childId: string | null
  mode: EnforcementMode
}): Promise<CountedSlot> {
  let client: SupabaseClient | null = null
  try {
    client = createServiceClient()
  } catch (err) {
    console.error('reserveCountedGameAction: service client unavailable:', err)
  }
  const reservation = client
    ? await reserveUsage({ ...input, requestId: crypto.randomUUID() }, client)
    : null
  const decision = decideReservation(reservation, input.mode)

  if (decision.kind === 'proceed') {
    if (decision.wouldBlock) {
      console.warn('[billing:shadow] would block', {
        userId: input.userId,
        feature: input.feature,
        reason: reasonForReservationBlock(decision.wouldBlock, input.feature),
        accessKind: reservation?.access_kind,
      })
    }
    return { ok: true, usageId: decision.usageId }
  }
  // A fresh request id can't replay or collide, so only blocked/unavailable reach here.
  const err =
    decision.kind === 'replay' ? reservationErrorResponse({ kind: 'previous_attempt_finished' }) : reservationErrorResponse(decision, input.feature)
  return { ok: false, response: Response.json(err.body, { status: err.status }) }
}
