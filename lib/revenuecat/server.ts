/**
 * Server-side RevenueCat REST helpers. SERVER ONLY: REVENUECAT_SECRET_KEY has
 * no NEXT_PUBLIC_ prefix. No SDK: one fetch, so it stays testable with a
 * mocked fetch.
 *
 * - deleteRevenueCatCustomer: account deletion (Phase 2).
 * - fetchSubscriberSnapshot + entitlementStatesFrom: the webhook's view of a
 *   customer (Phase 3; port of Kivi's subscriber-server.ts). The mapping is
 *   pure and unit-tested in server.test.ts.
 */

const REVENUECAT_API = 'https://api.revenuecat.com/v1'

export type RevenueCatDeleteResult =
  /** The key isn't configured (true until Phase 3), so there's nothing to delete. */
  | { ok: true; status: 'skipped' }
  /** RevenueCat deleted the customer. */
  | { ok: true; status: 'deleted' }
  /** RevenueCat never saw this user (no purchase, no app launch): already gone. */
  | { ok: true; status: 'not_found' }
  /** Anything else. Retryable: the caller must stop before deleting anything. */
  | { ok: false; status: 'error'; httpStatus?: number; message: string }

export interface RevenueCatDeps {
  /** Defaults to process.env.REVENUECAT_SECRET_KEY. */
  secretKey?: string | null
  /** Defaults to the global fetch. */
  fetch?: typeof fetch
}

/**
 * Deletes the RevenueCat customer whose app user id is the Supabase user id
 * (the app always configures Purchases with that id). Never throws.
 *
 * Deleting the customer does NOT cancel a store subscription: Apple and Google
 * keep billing until the parent cancels in the store. The UI says so.
 */
export async function deleteRevenueCatCustomer(
  userId: string,
  deps: RevenueCatDeps = {}
): Promise<RevenueCatDeleteResult> {
  const secretKey = deps.secretKey !== undefined ? deps.secretKey : process.env.REVENUECAT_SECRET_KEY
  if (!secretKey || !secretKey.trim()) return { ok: true, status: 'skipped' }

  const doFetch = deps.fetch ?? fetch
  let response: Response
  try {
    response = await doFetch(`${REVENUECAT_API}/subscribers/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${secretKey.trim()}`,
        'Content-Type': 'application/json',
      },
    })
  } catch (error) {
    return {
      ok: false,
      status: 'error',
      message: error instanceof Error ? error.message : 'network error',
    }
  }

  if (response.ok) return { ok: true, status: 'deleted' }
  if (response.status === 404) return { ok: true, status: 'not_found' }
  return {
    ok: false,
    status: 'error',
    httpStatus: response.status,
    message: `RevenueCat answered ${response.status}`,
  }
}


// ---------------------------------------------------------------------------
// Subscriber snapshot (GET /v1/subscribers/{app_user_id})
//
// The webhook event names the product that CHANGED (on a plan change, the OLD
// one) and events can arrive out of order, so the webhook writes from the
// customer's CURRENT state instead. Note the endpoint creates a customer that
// doesn't exist: only call it for an id a webhook event just named, and only
// after checking the Supabase user still exists (a deleted account's RevenueCat
// customer was deleted with it and must not come back).

/** The fields of one entitlement the mapping reads. RevenueCat adds fields over time. */
export interface RcEntitlement {
  product_identifier: string
  product_plan_identifier?: string | null
  expires_date: string | null
  purchase_date?: string | null
  grace_period_expires_date?: string | null
}

export interface RcSubscription {
  store?: string | null
  is_sandbox?: boolean | null
  billing_issues_detected_at?: string | null
  unsubscribe_detected_at?: string | null
  refunded_at?: string | null
  period_type?: string | null
}

export interface RcSubscriber {
  entitlements: Record<string, RcEntitlement>
  subscriptions: Record<string, RcSubscription>
}

export type EntitlementStatus = 'active' | 'in_grace_period' | 'expired'

export interface EntitlementState {
  entitlementId: string
  productId: string | null
  store: string | null
  status: EntitlementStatus
  periodStart: string | null
  /** When access ends: the paid period's end, or the grace period's while in grace. Null never expires. */
  periodEnd: string | null
  /** Null when unknown (no matching subscription, or a non-expiring entitlement). */
  willRenew: boolean | null
  /** What's kept in subscriptions.raw_snapshot: this entitlement and its subscription only. */
  raw: { entitlement: RcEntitlement; subscription: RcSubscription | null; source: 'snapshot' | 'event' }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}
const optStr = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)

/** Narrows the REST response. Null when it isn't a subscriber payload. */
export function parseSubscriberResponse(json: unknown): RcSubscriber | null {
  if (!isRecord(json) || !isRecord(json.subscriber)) return null
  const sub = json.subscriber
  if (!isRecord(sub.entitlements)) return null

  const entitlements: Record<string, RcEntitlement> = {}
  for (const [id, raw] of Object.entries(sub.entitlements)) {
    if (!isRecord(raw)) return null
    const product = optStr(raw.product_identifier)
    if (!product) return null
    if (raw.expires_date !== null && raw.expires_date !== undefined && typeof raw.expires_date !== 'string') return null
    entitlements[id] = {
      product_identifier: product,
      product_plan_identifier: optStr(raw.product_plan_identifier),
      expires_date: optStr(raw.expires_date),
      purchase_date: optStr(raw.purchase_date),
      grace_period_expires_date: optStr(raw.grace_period_expires_date),
    }
  }

  const subscriptions: Record<string, RcSubscription> = {}
  if (isRecord(sub.subscriptions)) {
    for (const [id, raw] of Object.entries(sub.subscriptions)) {
      if (!isRecord(raw)) continue
      subscriptions[id] = {
        store: optStr(raw.store),
        is_sandbox: typeof raw.is_sandbox === 'boolean' ? raw.is_sandbox : null,
        billing_issues_detected_at: optStr(raw.billing_issues_detected_at),
        unsubscribe_detected_at: optStr(raw.unsubscribe_detected_at),
        refunded_at: optStr(raw.refunded_at),
        period_type: optStr(raw.period_type),
      }
    }
  }
  return { entitlements, subscriptions }
}

/**
 * The subscription behind an entitlement. Play subscriptions can be keyed
 * `product:basePlan`, so fall back to that form.
 */
function subscriptionFor(sub: RcSubscriber, e: RcEntitlement): RcSubscription | null {
  const byProduct = sub.subscriptions[e.product_identifier]
  if (byProduct) return byProduct
  if (e.product_plan_identifier) {
    const byPlan = sub.subscriptions[`${e.product_identifier}:${e.product_plan_identifier}`]
    if (byPlan) return byPlan
  }
  const prefixed = Object.keys(sub.subscriptions).find((k) => k.startsWith(`${e.product_identifier}:`))
  return prefixed ? sub.subscriptions[prefixed] : null
}

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN)

/**
 * Pure: a subscriber snapshot → one state per entitlement.
 * - expires in the future → active (a CANCELLATION only sets
 *   unsubscribe_detected_at, so a cancelled subscriber stays active until
 *   expiry, with willRenew false);
 * - expired but inside a grace period → in_grace_period, until the grace end;
 * - a billing issue inside the paid period → in_grace_period;
 * - otherwise expired. No expiry at all (lifetime/promotional) → active.
 */
export function entitlementStatesFrom(sub: RcSubscriber, now: Date): EntitlementState[] {
  const t = now.getTime()
  return Object.entries(sub.entitlements).map(([entitlementId, e]) => {
    const subscription = subscriptionFor(sub, e)
    const expires = ms(e.expires_date)
    const grace = ms(e.grace_period_expires_date)
    const hasExpiry = e.expires_date !== null
    const expired = hasExpiry && !(expires > t)
    const inGrace = Number.isFinite(grace) && grace > t && expired
    const billingIssue = Boolean(subscription?.billing_issues_detected_at)
    const status: EntitlementStatus = inGrace ? 'in_grace_period' : expired ? 'expired' : billingIssue ? 'in_grace_period' : 'active'
    const willRenew = !subscription || !hasExpiry
      ? null
      : status !== 'expired' && !subscription.unsubscribe_detected_at && !subscription.refunded_at
    return {
      entitlementId,
      productId: e.product_identifier,
      store: subscription?.store ?? null,
      status,
      periodStart: e.purchase_date ?? null,
      periodEnd: inGrace ? (e.grace_period_expires_date ?? null) : e.expires_date,
      willRenew,
      raw: { entitlement: e, subscription, source: 'snapshot' },
    }
  })
}

export type SubscriberSnapshotResult =
  | { ok: true; subscriber: RcSubscriber }
  /** REVENUECAT_SECRET_KEY isn't set: the caller falls back to the event. */
  | { ok: false; status: 'not_configured' }
  /** Network, non-2xx or unexpected payload: retryable. */
  | { ok: false; status: 'error'; httpStatus?: number; message: string }

const SNAPSHOT_TIMEOUT_MS = 8_000

export async function fetchSubscriberSnapshot(
  appUserId: string,
  deps: RevenueCatDeps = {}
): Promise<SubscriberSnapshotResult> {
  const secretKey = deps.secretKey !== undefined ? deps.secretKey : process.env.REVENUECAT_SECRET_KEY
  if (!secretKey || !secretKey.trim()) return { ok: false, status: 'not_configured' }

  const doFetch = deps.fetch ?? fetch
  let response: Response
  try {
    response = await doFetch(`${REVENUECAT_API}/subscribers/${encodeURIComponent(appUserId)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${secretKey.trim()}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
    })
  } catch (error) {
    return { ok: false, status: 'error', message: error instanceof Error ? error.message : 'network error' }
  }
  if (!response.ok) {
    return { ok: false, status: 'error', httpStatus: response.status, message: `RevenueCat answered ${response.status}` }
  }
  const subscriber = parseSubscriberResponse(await response.json().catch(() => null))
  if (!subscriber) return { ok: false, status: 'error', message: 'unexpected subscriber payload' }
  return { ok: true, subscriber }
}
