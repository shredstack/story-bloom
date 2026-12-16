/**
 * `fetch` for the paywalled API routes: identical to `fetch`, plus a 402
 * `subscription_required` opens the paywall with its reason. The Response is
 * returned untouched (the body is read from a clone), so every caller keeps
 * its own error handling and can still show the body's kid-friendly `message`.
 *
 * Use it for every request to a route that calls requireAccess or
 * reserve_usage (lib/billing/plans.ts → PAYWALLED_FEATURES). Open routes
 * (Library, parent area, settings) keep plain `fetch`.
 */
import { subscriptionRequiredReason } from './paywall'
import { requestPaywall } from './paywallEvents'

export async function billingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init)
  if (response.status === 402) {
    let body: unknown = null
    try {
      body = await response.clone().json()
    } catch {
      // Not JSON: still a 402, so still the paywall.
    }
    const reason = subscriptionRequiredReason(402, body ?? { error: 'subscription_required' })
    if (reason) requestPaywall({ surface: 'server', reason })
  }
  return response
}
