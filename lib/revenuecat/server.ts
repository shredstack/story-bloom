/**
 * Server-side RevenueCat REST helpers. SERVER ONLY: REVENUECAT_SECRET_KEY has
 * no NEXT_PUBLIC_ prefix. No SDK: one fetch, so it stays testable with a
 * mocked fetch.
 *
 * Phase 2 only needs customer deletion (account deletion). Phase 3 adds the
 * subscriber snapshot read for the webhook here.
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
