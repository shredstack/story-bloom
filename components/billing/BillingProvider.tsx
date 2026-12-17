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
import type { BillingPeriod, PremiumOffer } from '@/lib/billing/premiumOffer'
import { usePlatform } from '@/lib/native/usePlatform'
import { initRevenueCat, isUserCancelledError } from '@/lib/revenuecat/client'
import { getNativePremiumOffer, purchasePremium, restorePremium } from '@/lib/revenuecat/purchase'
import {
  getWebManagementUrl,
  getWebPremiumOffer,
  isWebUserCancelledError,
  purchaseWebPremium,
  webBillingKey,
} from '@/lib/revenuecat/web'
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
  /**
   * Whether Premium can be bought where the parent is: always in the app (the
   * App Store / Google Play), and on the website once web checkout is
   * configured (NEXT_PUBLIC_RC_WEB_API_KEY; spec Phase 6).
   */
  canPurchaseHere: boolean
  /** What's on sale here, from the store itself; null when it has nothing to sell. */
  loadOffer: () => Promise<PremiumOffer | null>
  purchase: (period: BillingPeriod) => Promise<void>
  restore: () => Promise<void>
  /** RevenueCat's customer portal for a web subscription; null when there's none. Website only. */
  webManagementUrl: () => Promise<string | null>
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
 * - Configures RevenueCat for this user in the native app. On the website,
 *   RevenueCat Billing loads on first use (lib/revenuecat/web.ts), and only
 *   when web checkout is configured.
 * - Listens for paywall requests (lib/billing/paywallEvents.ts): a 402 from
 *   billingFetch, a locked button, Settings.
 * - Purchase and restore: the store's receipt unlocks the UI at once
 *   (`optimisticPremium`), then confirmPremium polls until the server agrees.
 *   If it never does, the server's answer wins and a notice offers Restore.
 *   The same holds for a web purchase (RevenueCat's checkout, on Stripe).
 */
export function BillingProvider({
  userId,
  email,
  children,
}: {
  userId: string
  /** The parent's sign-in email: the web checkout's receipt address. */
  email: string | null
  children: ReactNode
}) {
  const { isNative } = usePlatform()
  // The app sells through its store only (Guideline 3.1.1): never the web checkout.
  const webCheckout = !isNative && webBillingKey() !== null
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

  const loadOffer = useCallback(async (): Promise<PremiumOffer | null> => {
    if (isNative) return getNativePremiumOffer()
    if (webCheckout) return getWebPremiumOffer(userId)
    return null
  }, [isNative, webCheckout, userId])

  const purchase = useCallback(
    async (period: BillingPeriod) => {
      setBusy(true)
      try {
        const result = isNative
          ? await purchasePremium(period)
          : webCheckout
            ? await purchaseWebPremium(userId, period, email)
            : ({ status: 'unavailable', premium: false } as const)
        if (result.status === 'unavailable') {
          setNotice({
            kind: 'error',
            message: isNative
              ? "Subscriptions aren't available on this device right now. Please try again later."
              : "Subscriptions aren't available here right now. Please try again later.",
          })
        } else if (result.premium) {
          void afterStoreUnlock()
        } else {
          // Bought, but the store doesn't show Premium yet: let the server decide.
          void refresh()
        }
      } catch (err) {
        if (!isUserCancelledError(err) && !isWebUserCancelledError(err)) {
          console.error('[billing] purchase failed', err)
          setNotice({ kind: 'error', message: "The purchase didn't go through. You weren't charged." })
        }
      } finally {
        setBusy(false)
      }
    },
    [afterStoreUnlock, refresh, isNative, webCheckout, userId, email]
  )

  const webManagementUrl = useCallback(
    async () => (webCheckout ? getWebManagementUrl(userId) : null),
    [webCheckout, userId]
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
      canPurchaseHere: isNative || webCheckout,
      loadOffer,
      purchase,
      restore,
      webManagementUrl,
      busy,
    }
  }, [
    summary,
    loading,
    refresh,
    isNative,
    webCheckout,
    optimisticPremium,
    openPaywall,
    loadOffer,
    purchase,
    restore,
    webManagementUrl,
    busy,
  ])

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
