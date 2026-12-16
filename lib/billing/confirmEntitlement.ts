/**
 * After a store purchase or restore: wait for the server to agree. Ported from
 * Kivi's confirm-entitlement.
 *
 * The server learns about a purchase only when RevenueCat's webhook lands
 * (seconds later), so reading /api/billing/access the moment the store
 * returns gets the old answer. Instead the store's own receipt unlocks the UI
 * at once (optimistic, UX only: every server gate still re-checks), and this
 * polls until the server says Premium. If it never does, the server's answer
 * wins and the parent is offered Restore.
 *
 * Client-safe. I/O is injected so the schedule is unit-tested without timers.
 */
import type { AccessSummary } from './access'
import { parseAccessSummary } from './paywall'

/** About 30 s in all, front-loaded for the usual 1–3 s webhook hop. */
export const CONFIRM_DELAYS_MS = [1_000, 1_500, 2_500, 4_000, 6_000, 7_000, 8_000] as const

export interface ConfirmDeps {
  sleep: (ms: number) => Promise<void>
  /** The current summary, or null when it couldn't be read. */
  readAccess: () => Promise<AccessSummary | null>
}

export async function readAccessFromServer(): Promise<AccessSummary | null> {
  const res = await fetch('/api/billing/access', { cache: 'no-store' })
  if (!res.ok) return null
  return parseAccessSummary(await res.json())
}

export const browserConfirmDeps: ConfirmDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readAccess: readAccessFromServer,
}

/**
 * Resolves with the first summary that says Premium, or null once the
 * schedule runs out. Never throws: a dropped request is one missed poll.
 */
export async function confirmPremium(
  deps: ConfirmDeps = browserConfirmDeps,
  delays: readonly number[] = CONFIRM_DELAYS_MS
): Promise<AccessSummary | null> {
  for (const delay of delays) {
    await deps.sleep(delay)
    try {
      const summary = await deps.readAccess()
      if (summary?.state.kind === 'premium') return summary
    } catch {
      // One missed poll, not a failed purchase.
    }
  }
  return null
}
