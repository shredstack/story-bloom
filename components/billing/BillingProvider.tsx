'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AccessBlockReason, AccessSummary } from '@/lib/billing/access'
import type { PaywalledFeature } from '@/lib/billing/plans'
import { confirmPremium, readAccessFromServer } from '@/lib/billing/confirmEntitlement'
import {
  effectiveReason,
  featureLock,
  freeStoriesLeft,
  paywallActive,
  type FeatureLock,
} from '@/lib/billing/paywall'
import { onPaywallRequest, type PaywallRequest, type PaywallSurface } from '@/lib/billing/paywallEvents'
import { usePlatform } from '@/lib/native/usePlatform'
import { initRevenueCat, isUserCancelledError } from '@/lib/revenuecat/client'
import { purchasePremium, restorePremium, type BillingPeriod } from '@/lib/revenuecat/purchase'
import { PaywallSheet } from './PaywallSheet'
import { PurchaseNotice, type Notice } from './PurchaseNotice'

interface BillingContextValue {
  /** Null until loaded, and when it can't be read (the UI then shows no locks). */
  summary: AccessSummary | null
  loading: boolean
  refresh: () => Promise<void>
  /** Whether paywall UI (locks, badges, Settings → Subscription) shows at all. */
  active: boolean
  /** The store said Premium; the server hasn't confirmed yet (UX only). */
  optimisticPremium: boolean
  isPremium: boolean
  lockFor: (feature: PaywalledFeature) => FeatureLock
  freeStoriesLeft: number | null
  openPaywall: (surface: PaywallSurface, reason?: AccessBlockReason | null) => void
  purchase: (period: BillingPeriod) => Promise<void>
  restore: () => Promise<void>
  busy: boolean
}

const BillingContext = createContext<BillingContextValue | null>(null)

export function useBilling(): BillingContextValue {
  const value = useContext(BillingContext)
  if (!value) throw new Error('useBilling must be used within BillingProvider')
  return value
}

/**
 * Billing state for the signed-in parent, and the one paywall sheet. Mounted
 * once in ProtectedLayoutClient.
 *
 * - Reads GET /api/billing/access on mount, when the app comes back to the
 *   foreground, after a 402, and after a purchase.
 * - Configures RevenueCat for this user in the native app (a no-op on web).
 * - Listens for paywall requests (lib/billing/paywallEvents.ts): a 402 from
 *   billingFetch, a locked button, Settings.
 * - Purchase and restore: the store's receipt unlocks the UI at once
 *   (`optimisticPremium`), then confirmPremium polls until the server agrees.
 *   If it never does, the server's answer wins and a notice offers Restore.
 */
export function BillingProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const { isNative } = usePlatform()
  const [summary, setSummary] = useState<AccessSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [optimisticPremium, setOptimisticPremium] = useState(false)
  const [request, setRequest] = useState<PaywallRequest | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  // Read by event callbacks (paywall requests) that shouldn't resubscribe on
  // every summary change; synced after commit, never during render.
  const summaryRef = useRef<AccessSummary | null>(null)
  useEffect(() => {
    summaryRef.current = summary
  }, [summary])

  // Stable so PurchaseNotice's auto-dismiss timer isn't re-armed by unrelated
  // provider re-renders (busy toggling, a background refresh).
  const dismissNotice = useCallback(() => setNotice(null), [])
  const closePaywall = useCallback(() => setRequest(null), [])

  const refresh = useCallback(async () => {
    try {
      const next = await readAccessFromServer()
      // An unreadable answer keeps the last good one rather than unlocking.
      if (next) setSummary(next)
      if (next?.state.kind === 'premium') setOptimisticPremium(false)
    } catch {
      // Offline: keep what we have.
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  useEffect(() => {
    initRevenueCat(userId).catch((err: unknown) => console.warn('[revenuecat] configure failed', err))
  }, [userId])

  useEffect(
    () =>
      onPaywallRequest((next) => {
        setRequest({ ...next, reason: next.reason ? effectiveReason(next.reason, summaryRef.current) : null })
        // A 402 means the server's view moved on (a story counted, a lapse).
        if (next.surface === 'server') void refresh()
      }),
    [refresh]
  )

  const openPaywall = useCallback((surface: PaywallSurface, reason: AccessBlockReason | null = null) => {
    setRequest({ surface, reason: reason ? effectiveReason(reason, summaryRef.current) : null })
  }, [])

  /** The store unlocked Premium: unlock now, then wait for the server. */
  const afterStoreUnlock = useCallback(async () => {
    setOptimisticPremium(true)
    setRequest(null)
    setNotice({ kind: 'confirming' })
    const confirmed = await confirmPremium()
    if (confirmed) {
      setSummary(confirmed)
      setOptimisticPremium(false)
      setNotice({ kind: 'confirmed' })
      return
    }
    // The server never agreed: its answer replaces the optimistic unlock, but
    // a parent who paid must hear why and get Restore in place.
    console.warn('[billing] server never confirmed a store purchase')
    setOptimisticPremium(false)
    await refresh()
    setNotice({ kind: 'not_confirmed' })
  }, [refresh])

  const purchase = useCallback(
    async (period: BillingPeriod) => {
      setBusy(true)
      try {
        const result = await purchasePremium(period)
        if (result.status === 'unavailable') {
          setNotice({ kind: 'error', message: "Subscriptions aren't available on this device right now. Please try again later." })
        } else if (result.premium) {
          void afterStoreUnlock()
        } else {
          // Bought, but the store doesn't show Premium yet: let the server decide.
          void refresh()
        }
      } catch (err) {
        if (!isUserCancelledError(err)) {
          console.error('[billing] purchase failed', err)
          setNotice({ kind: 'error', message: "The purchase didn't go through. You weren't charged." })
        }
      } finally {
        setBusy(false)
      }
    },
    [afterStoreUnlock, refresh]
  )

  const restore = useCallback(async () => {
    setBusy(true)
    try {
      const { premium } = await restorePremium()
      if (premium) {
        void afterStoreUnlock()
      } else {
        setNotice({ kind: 'info', message: 'No StoryBloom Premium purchase was found for this store account.' })
        void refresh()
      }
    } catch (err) {
      console.error('[billing] restore failed', err)
      setNotice({ kind: 'error', message: "Couldn't restore purchases. Please try again." })
    } finally {
      setBusy(false)
    }
  }, [afterStoreUnlock, refresh])

  const value = useMemo<BillingContextValue>(() => {
    const active = summary ? paywallActive(summary.enforcement, isNative) : false
    return {
      summary,
      loading,
      refresh,
      active,
      optimisticPremium,
      isPremium: optimisticPremium || summary?.state.kind === 'premium',
      lockFor: (feature) => featureLock(summary, feature, { isNative, optimisticPremium }),
      freeStoriesLeft: optimisticPremium ? null : freeStoriesLeft(summary, isNative),
      openPaywall,
      purchase,
      restore,
      busy,
    }
  }, [summary, loading, refresh, isNative, optimisticPremium, openPaywall, purchase, restore, busy])

  return (
    <BillingContext.Provider value={value}>
      {children}
      {request && <PaywallSheet request={request} onClose={closePaywall} />}
      {notice && (
        <PurchaseNotice
          notice={notice}
          busy={busy}
          onRestore={() => void restore()}
          onDismiss={dismissNotice}
        />
      )}
    </BillingContext.Provider>
  )
}
