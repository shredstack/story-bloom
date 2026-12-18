/**
 * Account deletion, in order (spec Phase 2, `DELETE /api/account`):
 *
 *   0. cancel web subscriptions  (Phase 6: StoryBloom is the seller there, so a
 *                                 deleted account must never be charged again;
 *                                 a failure stops here: nothing deleted yet)
 *   1. the RevenueCat customer   (a failure stops here: nothing deleted yet)
 *   2. the account's Storage objects (a failure stops here: the auth user stays)
 *   3. the auth user              (every table cascades from auth.users)
 *
 * Immediate and inline: no grace period, no background job. Each step is safe
 * to repeat, so a parent who sees "try again" after a partial failure simply
 * retries: a cancelled web subscription no longer needs cancelling,
 * RevenueCat answers 404 (counted as done), Storage re-lists what's left, and
 * an auth user that's already gone counts as deleted.
 *
 * Pure apart from the injected steps, so the ordering and abort behaviour are
 * unit-tested (deleteAccount.test.ts). lib/account/server.ts wires the real
 * clients; app/api/account/route.ts only does auth and HTTP.
 */

import type { RevenueCatDeleteResult } from '@/lib/revenuecat/server'
import type { WebCancelResult } from '@/lib/revenuecat/webSubscriptions'
import type { StorageDeletionResult } from './storage'

/** The text the parent types, and the API requires, to confirm. */
export const DELETE_CONFIRMATION = 'DELETE'

export type AuthUserDeleteResult =
  | { ok: true; status: 'deleted' | 'not_found' }
  | { ok: false; message: string }

export interface DeleteAccountDeps {
  cancelWebSubscriptions(userId: string): Promise<WebCancelResult>
  deleteRevenueCatCustomer(userId: string): Promise<RevenueCatDeleteResult>
  deleteStorage(userId: string): Promise<StorageDeletionResult>
  deleteAuthUser(userId: string): Promise<AuthUserDeleteResult>
  /** Structured log line. Never pass personal data: ids and counts only. */
  log?(event: string, fields: Record<string, unknown>): void
  /** Clock for the per-step `ms` in the logs. Defaults to Date.now. */
  now?(): number
}

export type DeleteAccountStep = 'web_subscription' | 'revenuecat' | 'storage' | 'auth'

export type DeleteAccountOutcome =
  | {
      ok: true
      /** Web subscriptions cancelled so they never charge again (0 for almost everyone). */
      webSubscriptionsCancelled: number
      revenueCat: 'skipped' | 'deleted' | 'not_found'
      storageRemoved: Record<string, number>
      authUser: 'deleted' | 'not_found'
    }
  | {
      ok: false
      step: DeleteAccountStep
      /** Always true today: every step is idempotent. */
      retryable: true
      /** For logs only; never shown to the parent. */
      detail: string
    }

export type DeleteBodyResult =
  | { ok: true; password: string }
  | { ok: false; error: 'confirmation_required' | 'password_required'; message: string }

/**
 * The body must be `{ confirm: 'DELETE', password: '<account password>' }`
 * (extra keys are ignored). The password is checked by the route
 * (lib/account/reauth.ts); here it only has to be a non-empty string.
 */
export function parseDeleteAccountBody(body: unknown): DeleteBodyResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'confirmation_required', message: `Type ${DELETE_CONFIRMATION} to confirm.` }
  }
  const { confirm, password } = body as Record<string, unknown>
  if (confirm !== DELETE_CONFIRMATION) {
    return { ok: false, error: 'confirmation_required', message: `Type ${DELETE_CONFIRMATION} to confirm.` }
  }
  if (typeof password !== 'string' || password.length === 0) {
    return { ok: false, error: 'password_required', message: 'Enter your password to confirm.' }
  }
  return { ok: true, password }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function deleteAccount(userId: string, deps: DeleteAccountDeps): Promise<DeleteAccountOutcome> {
  const log = deps.log ?? (() => {})
  const now = deps.now ?? Date.now
  // Each step's log line carries how long it took (`ms`), and the last line the
  // total, so a large account creeping toward the route's maxDuration shows up
  // in the logs before it turns into a timeout.
  const startedAt = now()
  let stepStartedAt = startedAt
  const stepMs = () => {
    const at = now()
    const ms = at - stepStartedAt
    stepStartedAt = at
    return ms
  }
  const fail = (step: DeleteAccountStep, detail: string): DeleteAccountOutcome => {
    log('account_delete_failed', { userId, step, detail, ms: stepMs(), totalMs: now() - startedAt })
    return { ok: false, step, retryable: true, detail }
  }

  log('account_delete_started', { userId })

  // 0. Web subscriptions. StoryBloom sold them, so nobody else will stop the
  //    charges: cancel before anything is deleted, and stop if that fails.
  //    (After step 1 the RevenueCat customer, and with it the way to find
  //    them, would be gone.)
  let web: WebCancelResult
  try {
    web = await deps.cancelWebSubscriptions(userId)
  } catch (error) {
    return fail('web_subscription', errorMessage(error))
  }
  if (!web.ok) return fail('web_subscription', web.httpStatus ? `http ${web.httpStatus}` : web.message)
  const webSubscriptionsCancelled = web.status === 'cancelled' ? web.cancelled : 0
  log('account_delete_web_subscriptions', { userId, cancelled: webSubscriptionsCancelled, ms: stepMs() })

  // 1. RevenueCat. Before anything else, so a failure leaves the account whole.
  //    The tradeoff: if Storage then fails for good, the RevenueCat customer is
  //    gone while the account survives, and a subscriber's entitlement is
  //    missing until they tap Restore Purchases (the store re-creates the
  //    customer). Recoverable, unlike the reverse order, which could leave a
  //    RevenueCat record for a deleted account with nothing left to retry it.
  let rc: RevenueCatDeleteResult
  try {
    rc = await deps.deleteRevenueCatCustomer(userId)
  } catch (error) {
    return fail('revenuecat', errorMessage(error))
  }
  if (!rc.ok) return fail('revenuecat', rc.httpStatus ? `http ${rc.httpStatus}` : rc.message)
  log('account_delete_revenuecat', { userId, status: rc.status, ms: stepMs() })

  // 2. Storage. Must finish before the auth user goes: afterwards nothing
  //    would link these objects to anyone, and a retry couldn't find them.
  let storage: StorageDeletionResult
  try {
    storage = await deps.deleteStorage(userId)
  } catch (error) {
    return fail('storage', errorMessage(error))
  }
  if (!storage.ok) {
    log('account_delete_storage_partial', { userId, bucket: storage.bucket, removed: storage.removed }) // fail() below carries the timing
    return fail('storage', `${storage.bucket ?? 'lookup'}: ${storage.message}`)
  }
  log('account_delete_storage', { userId, removed: storage.removed, ms: stepMs() })

  // 3. The auth user. Every public table cascades from it (see the spec's
  //    Phase 2 implementation notes for the FK audit).
  let auth: AuthUserDeleteResult
  try {
    auth = await deps.deleteAuthUser(userId)
  } catch (error) {
    return fail('auth', errorMessage(error))
  }
  if (!auth.ok) return fail('auth', auth.message)

  log('account_delete_finished', { userId, authUser: auth.status, ms: stepMs(), totalMs: now() - startedAt })
  return {
    ok: true,
    webSubscriptionsCancelled,
    revenueCat: rc.status,
    storageRemoved: storage.removed,
    authUser: auth.status,
  }
}

/** HTTP status and JSON body for an outcome. Kept here so it's tested with the rest. */
export function deleteOutcomeResponse(outcome: DeleteAccountOutcome): { status: number; body: Record<string, unknown> } {
  if (outcome.ok) {
    return {
      status: 200,
      body: {
        deleted: true,
        webSubscriptionsCancelled: outcome.webSubscriptionsCancelled,
        // The store keeps billing until the parent cancels there; the UI repeats this.
        storeSubscriptionNote:
          'Deleting your account does not cancel an App Store or Google Play subscription. Cancel it in your store subscription settings.',
      },
    }
  }
  const byStep: Record<DeleteAccountStep, { status: number; error: string }> = {
    web_subscription: { status: 502, error: 'web_subscription_cancel_failed' },
    revenuecat: { status: 502, error: 'billing_provider_unavailable' },
    storage: { status: 500, error: 'storage_delete_failed' },
    auth: { status: 500, error: 'account_delete_failed' },
  }
  const { status, error } = byStep[outcome.step]
  return {
    status,
    body: {
      deleted: false,
      error,
      retryable: outcome.retryable,
      message:
        outcome.step === 'web_subscription'
          ? "We couldn't cancel your StoryBloom web subscription, so nothing was deleted. Please try again in a few minutes, or cancel it first in Parents → Subscription → Manage subscription."
          : outcome.step === 'revenuecat'
            ? "We couldn't reach our billing provider, so nothing was deleted. Please try again in a few minutes."
            : 'Your account was only partly deleted. Please try again; it will pick up where it left off.',
    },
  }
}
