/**
 * RevenueCat webhook handling, with every I/O step injected so it's
 * unit-testable (webhook.test.ts). The route (app/api/revenuecat/webhook) only
 * wires the real dependencies. Port of Kivi's route + Inngest function, with
 * the fixes from docs/proposals/app-store-launch-and-subscriptions.md →
 * "Webhook":
 *
 * 1. Auth: `Authorization: Bearer <REVENUECAT_WEBHOOK_SECRET>`, constant-time.
 *    Wrong or unset secret → 403.
 * 2. Malformed body (not JSON, or `event` isn't an object) → 400. The
 *    `store:secrets` probe relies on "right secret + malformed body = 400".
 * 3. For each Supabase user the event names (app_user_id; both sides of a
 *    TRANSFER): skip ids that aren't UUIDs or aren't users (200, so RevenueCat
 *    doesn't retry forever); otherwise re-fetch the subscriber snapshot and
 *    upsert `subscriptions` on (user_id, entitlement_id).
 * 4. Inline, no queue: a failure answers 5xx so RevenueCat retries.
 *
 * Sandbox events are accepted: App Review and TestFlight purchases are sandbox
 * and their rows expire on their own.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import {
  entitlementStatesFrom,
  type EntitlementState,
  type EntitlementStatus,
  type SubscriberSnapshotResult,
} from './server'

// ---------------------------------------------------------------------------
// Auth

/**
 * Constant-time check of the Authorization header against the shared secret.
 * Both sides are hashed first so timingSafeEqual always compares equal-length
 * buffers: a length difference neither throws nor leaks through timing. An
 * unset or blank secret never matches (fail closed).
 */
export function bearerSecretMatches(authorization: string | null, secret: string | undefined): boolean {
  const expectedSecret = secret?.trim()
  if (!expectedSecret) return false
  const given = createHash('sha256').update(authorization ?? '').digest()
  const expected = createHash('sha256').update(`Bearer ${expectedSecret}`).digest()
  return timingSafeEqual(given, expected)
}

// ---------------------------------------------------------------------------
// Parsing

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface WebhookEvent {
  id: string | null
  type: string
  environment: string | null
  /** Supabase user ids the event names (UUIDs only, deduplicated). */
  userIds: string[]
  /** How many named ids weren't UUIDs (anonymous RevenueCat ids, TEST events). */
  nonUuidIds: number
  entitlementIds: string[]
  productId: string | null
  store: string | null
  purchasedAtMs: number | null
  expirationAtMs: number | null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}
const optStr = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [])

/** Null = malformed (400). An event we can't act on still parses, with no userIds. */
export function parseWebhookBody(body: unknown): WebhookEvent | null {
  if (!isRecord(body) || !isRecord(body.event)) return null
  const e = body.event
  const named = [optStr(e.app_user_id), ...strings(e.transferred_from), ...strings(e.transferred_to)].filter(
    (x): x is string => x !== null
  )
  const unique = [...new Set(named)]
  const userIds = unique.filter((id) => UUID.test(id)).map((id) => id.toLowerCase())
  const entitlementIds = [...new Set([...strings(e.entitlement_ids), ...(optStr(e.entitlement_id) ? [e.entitlement_id as string] : [])])]
  return {
    id: optStr(e.id),
    type: optStr(e.type) ?? 'UNKNOWN',
    environment: optStr(e.environment),
    userIds: [...new Set(userIds)],
    nonUuidIds: unique.length - userIds.length,
    entitlementIds,
    productId: optStr(e.product_id),
    // Events say APP_STORE / RC_BILLING; subscriber snapshots, and so the
    // `subscriptions` table, say app_store / rc_billing. One spelling.
    store: optStr(e.store)?.toLowerCase() ?? null,
    purchasedAtMs: optNum(e.purchased_at_ms),
    expirationAtMs: optNum(e.expiration_at_ms),
  }
}

// ---------------------------------------------------------------------------
// States → rows

/**
 * Fallback when REVENUECAT_SECRET_KEY isn't set: the state the event alone
 * implies, for the entitlements it names. Unlike Kivi's fallback, a
 * CANCELLATION is NOT an expiry: the subscriber has paid through
 * expiration_at, so it stays active until then (will_renew false).
 */
export function statesFromEvent(event: WebhookEvent, now: Date): EntitlementState[] {
  const expiresAt = event.expirationAtMs !== null ? new Date(event.expirationAtMs) : null
  const inFuture = expiresAt === null || expiresAt.getTime() > now.getTime()
  let status: EntitlementStatus
  let willRenew: boolean | null
  switch (event.type) {
    case 'EXPIRATION':
      status = 'expired'
      willRenew = false
      break
    case 'BILLING_ISSUE':
      status = inFuture ? 'in_grace_period' : 'expired'
      willRenew = null
      break
    case 'CANCELLATION':
      status = inFuture ? 'active' : 'expired'
      willRenew = false
      break
    default:
      status = inFuture ? 'active' : 'expired'
      willRenew = expiresAt === null ? null : inFuture
  }
  return event.entitlementIds.map((entitlementId) => ({
    entitlementId,
    productId: event.productId,
    store: event.store,
    status,
    periodStart: event.purchasedAtMs !== null ? new Date(event.purchasedAtMs).toISOString() : null,
    periodEnd: expiresAt ? expiresAt.toISOString() : null,
    willRenew,
    raw: {
      entitlement: {
        product_identifier: event.productId ?? '',
        expires_date: expiresAt ? expiresAt.toISOString() : null,
      },
      subscription: null,
      source: 'event',
    },
  }))
}

/**
 * The snapshot's states, plus every entitlement the event named that the
 * snapshot no longer lists (a refund or revocation removed it): expired.
 */
export function statesFromSnapshot(
  snapshotStates: EntitlementState[],
  event: WebhookEvent
): EntitlementState[] {
  const missing = event.entitlementIds
    .filter((id) => !snapshotStates.some((s) => s.entitlementId === id))
    .map<EntitlementState>((entitlementId) => ({
      entitlementId,
      productId: event.productId,
      store: event.store,
      status: 'expired',
      periodStart: null,
      periodEnd: event.expirationAtMs !== null ? new Date(event.expirationAtMs).toISOString() : null,
      willRenew: false,
      raw: { entitlement: { product_identifier: event.productId ?? '', expires_date: null }, subscription: null, source: 'event' },
    }))
  return [...snapshotStates, ...missing]
}

export interface SubscriptionUpsertRow {
  user_id: string
  entitlement_id: string
  product_id: string | null
  store: string | null
  status: EntitlementStatus
  period_start: string | null
  period_end: string | null
  will_renew: boolean | null
  rc_user_id: string
  raw_snapshot: Record<string, unknown>
  updated_at: string
}

export function subscriptionRows(
  userId: string,
  states: EntitlementState[],
  event: WebhookEvent,
  now: Date
): SubscriptionUpsertRow[] {
  return states.map((s) => ({
    user_id: userId,
    entitlement_id: s.entitlementId,
    product_id: s.productId,
    store: s.store,
    status: s.status,
    period_start: s.periodStart,
    period_end: s.periodEnd,
    will_renew: s.willRenew,
    rc_user_id: userId,
    raw_snapshot: {
      ...s.raw,
      event: { id: event.id, type: event.type, environment: event.environment },
    },
    updated_at: now.toISOString(),
  }))
}

// ---------------------------------------------------------------------------
// Handler

export interface WebhookDeps {
  secret: string | undefined
  /** False when no Supabase user has this id. Throws on a lookup failure (→ 500). */
  userExists(userId: string): Promise<boolean>
  fetchSnapshot(userId: string): Promise<SubscriberSnapshotResult>
  /** Upsert on (user_id, entitlement_id). Throws on failure (→ 500). */
  upsert(rows: SubscriptionUpsertRow[]): Promise<void>
  now?: () => Date
  log?: (level: 'info' | 'warn' | 'error', message: string, fields: Record<string, unknown>) => void
}

export interface WebhookResult {
  status: number
  body: Record<string, unknown>
}

type UserOutcome = 'synced' | 'unknown_user' | 'no_entitlements'

export async function handleRevenueCatWebhook(
  authorization: string | null,
  rawBody: string,
  deps: WebhookDeps
): Promise<WebhookResult> {
  const log = deps.log ?? ((level, message, fields) => console[level](message, fields))
  if (!bearerSecretMatches(authorization, deps.secret)) {
    return { status: 403, body: { error: 'Forbidden' } }
  }

  let json: unknown
  try {
    json = JSON.parse(rawBody)
  } catch {
    return { status: 400, body: { error: 'invalid_body' } }
  }
  const event = parseWebhookBody(json)
  if (!event) return { status: 400, body: { error: 'invalid_body' } }

  const context = { eventId: event.id, type: event.type, environment: event.environment }
  if (event.userIds.length === 0) {
    // TEST events, anonymous RevenueCat ids: nothing of ours to update, and a
    // non-2xx would make RevenueCat retry it forever.
    log('info', 'revenuecat webhook: no Supabase user in event; ignored', { ...context, nonUuidIds: event.nonUuidIds })
    return { status: 200, body: { ok: true, ignored: 'no_supabase_user' } }
  }

  const now = (deps.now ?? (() => new Date()))()
  const outcomes: Record<string, UserOutcome> = {}
  try {
    for (const userId of event.userIds) {
      if (!(await deps.userExists(userId))) {
        // A deleted account (or another project's id). Don't call RevenueCat:
        // the snapshot endpoint would re-create the deleted customer.
        log('warn', 'revenuecat webhook: unknown user; ignored', { ...context, userId })
        outcomes[userId] = 'unknown_user'
        continue
      }

      const snapshot = await deps.fetchSnapshot(userId)
      let states: EntitlementState[]
      if (snapshot.ok) {
        states = statesFromSnapshot(entitlementStatesFrom(snapshot.subscriber, now), event)
      } else if (snapshot.status === 'not_configured') {
        log('warn', 'revenuecat webhook: REVENUECAT_SECRET_KEY unset; writing from the event alone', { ...context, userId })
        states = statesFromEvent(event, now)
      } else {
        // Retryable: RevenueCat redelivers, and the next try reads the truth.
        log('error', 'revenuecat webhook: subscriber snapshot failed', {
          ...context,
          userId,
          httpStatus: snapshot.httpStatus,
          message: snapshot.message,
        })
        return { status: 502, body: { error: 'snapshot_unavailable' } }
      }

      if (states.length === 0) {
        outcomes[userId] = 'no_entitlements'
        continue
      }
      await deps.upsert(subscriptionRows(userId, states, event, now))
      outcomes[userId] = 'synced'
      log('info', 'revenuecat webhook: synced', {
        ...context,
        userId,
        source: snapshot.ok ? 'snapshot' : 'event',
        states: states.map((s) => ({ entitlement: s.entitlementId, status: s.status, periodEnd: s.periodEnd })),
      })
    }
  } catch (error) {
    log('error', 'revenuecat webhook: sync failed', {
      ...context,
      error: error instanceof Error ? error.message : String(error),
    })
    return { status: 500, body: { error: 'sync_failed' } }
  }

  return { status: 200, body: { ok: true, users: outcomes } }
}
