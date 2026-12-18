/**
 * Cancelling a parent's web subscription when they delete their account
 * (spec Phase 6). SERVER ONLY.
 *
 * On the App Store and Google Play the store is the seller: deleting the
 * account leaves the store subscription to the parent, and the UI says so. On
 * the website StoryBloom is the seller (RevenueCat Billing on Stripe), so a
 * deleted account must never be charged again: its web subscriptions are
 * cancelled before anything is deleted, and if that can't be done, nothing
 * is deleted.
 *
 * RevenueCat API v2 (`REVENUECAT_SUBSCRIPTIONS_KEY`, a v2 secret key with
 * Customer information → Subscriptions read & write; `REVENUECAT_PROJECT_ID`):
 *   GET  /v2/projects/{p}/customers/{user}/subscriptions
 *   POST /v2/projects/{p}/subscriptions/{id}/actions/cancel
 * A cancel stops renewal at the end of the paid period (RevenueCat Billing
 * subscriptions only). It doesn't refund; the account is gone either way.
 *
 * Without the key, the `subscriptions` table decides: an account with no web
 * subscription that might renew is deleted as before (every account until web
 * checkout launches), and one with such a subscription isn't.
 *
 * Pure apart from the injected fetch and lookup; unit-tested in
 * webSubscriptions.test.ts.
 */

const API = 'https://api.revenuecat.com/v2'
const RC_BILLING = 'rc_billing'

export type WebCancelResult =
  /** No web subscription that will renew: nothing to cancel. */
  | { ok: true; status: 'none' }
  /** Every renewing web subscription was cancelled. */
  | { ok: true; status: 'cancelled'; cancelled: number }
  /** Retryable; the caller must stop before deleting anything. */
  | { ok: false; reason: 'not_configured' | 'error'; httpStatus?: number; message: string }

export interface WebSubscriptionDeps {
  /** Defaults to process.env.REVENUECAT_SUBSCRIPTIONS_KEY. */
  apiKey?: string | null
  /** Defaults to process.env.REVENUECAT_PROJECT_ID. */
  projectId?: string | null
  /** Defaults to the global fetch. */
  fetch?: typeof fetch
  /**
   * Whether `subscriptions` holds a web subscription that may still renew
   * (store `rc_billing`, not expired, `will_renew` not false). Used when the
   * key isn't configured.
   */
  hasRenewingWebSubscription(userId: string): Promise<boolean>
}

interface RcSubscription {
  id: string
  store: string | null
  status: string | null
  autoRenewalStatus: string | null
}

/** A web subscription that will charge again unless cancelled. */
export function needsCancel(s: RcSubscription): boolean {
  return (
    s.store === RC_BILLING &&
    s.status !== 'expired' &&
    s.autoRenewalStatus !== 'will_not_renew'
  )
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

export function parseSubscription(raw: unknown): RcSubscription | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = str(r.id)
  if (!id) return null
  return {
    id,
    store: str(r.store)?.toLowerCase() ?? null,
    status: str(r.status),
    autoRenewalStatus: str(r.auto_renewal_status),
  }
}

function fail(message: string, httpStatus?: number): WebCancelResult {
  return { ok: false, reason: 'error', message, ...(httpStatus ? { httpStatus } : {}) }
}

export async function cancelWebSubscriptions(userId: string, deps: WebSubscriptionDeps): Promise<WebCancelResult> {
  const apiKey = (deps.apiKey !== undefined ? deps.apiKey : process.env.REVENUECAT_SUBSCRIPTIONS_KEY)?.trim()
  const projectId = (deps.projectId !== undefined ? deps.projectId : process.env.REVENUECAT_PROJECT_ID)?.trim()

  if (!apiKey || !projectId) {
    let renewing: boolean
    try {
      renewing = await deps.hasRenewingWebSubscription(userId)
    } catch (error) {
      return fail(`subscriptions lookup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!renewing) return { ok: true, status: 'none' }
    return {
      ok: false,
      reason: 'not_configured',
      message: 'a web subscription may renew, and REVENUECAT_SUBSCRIPTIONS_KEY / REVENUECAT_PROJECT_ID are unset',
    }
  }

  const doFetch = deps.fetch ?? fetch
  const call = async (path: string, init: RequestInit = {}): Promise<Response> =>
    doFetch(path.startsWith('http') ? path : `${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    })
  const project = `/projects/${encodeURIComponent(projectId)}`

  // Every subscription the customer has (paged).
  const subscriptions: RcSubscription[] = []
  let next: string | null = `${project}/customers/${encodeURIComponent(userId)}/subscriptions?limit=100`
  try {
    while (next) {
      const response = await call(next)
      // RevenueCat never saw this user: nothing was ever bought.
      if (response.status === 404) return { ok: true, status: 'none' }
      if (!response.ok) return fail(`listing subscriptions: RevenueCat answered ${response.status}`, response.status)
      const body = (await response.json()) as { items?: unknown[]; next_page?: unknown }
      for (const item of body.items ?? []) {
        const s = parseSubscription(item)
        if (s) subscriptions.push(s)
      }
      const page = str(body.next_page)
      // next_page is a path from the API root (`/v2/projects/…`).
      next = page ? (page.startsWith('http') ? page : `https://api.revenuecat.com${page}`) : null
    }
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'network error')
  }

  const toCancel = subscriptions.filter(needsCancel)
  if (toCancel.length === 0) return { ok: true, status: 'none' }

  for (const s of toCancel) {
    const path = `${project}/subscriptions/${encodeURIComponent(s.id)}`
    try {
      const response = await call(`${path}/actions/cancel`, { method: 'POST' })
      if (response.ok) continue
      // Not cancelled by this call (already cancelled, mid-change, …): what
      // matters is whether it will still renew, so read it again.
      const check = await call(path)
      const after = check.ok ? parseSubscription(await check.json()) : null
      if (after && !needsCancel(after)) continue
      return fail(`cancelling a web subscription: RevenueCat answered ${response.status}`, response.status)
    } catch (error) {
      return fail(error instanceof Error ? error.message : 'network error')
    }
  }
  return { ok: true, status: 'cancelled', cancelled: toCancel.length }
}
