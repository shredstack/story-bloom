/**
 * How any code asks for the paywall: a hook's 402, a locked button, the
 * Settings page. Client-safe and framework-free, so a plain fetch helper can
 * raise it without React; `BillingProvider` is the one listener, and it owns
 * the sheet. With no listener (signed out, a page outside the protected
 * layout) a request is simply dropped.
 */
import type { AccessBlockReason } from './access'

/** Where the paywall was opened from (for copy and for logs). */
export type PaywallSurface =
  | 'story'
  | 'games'
  | 'game'
  | 'settings'
  | 'server'

export interface PaywallRequest {
  surface: PaywallSurface
  /** Why it's locked; null opens the plain "what Premium includes" sheet. */
  reason: AccessBlockReason | null
}

type Listener = (request: PaywallRequest) => void

const listeners = new Set<Listener>()

export function onPaywallRequest(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function requestPaywall(request: PaywallRequest): void {
  for (const listener of listeners) listener(request)
}
