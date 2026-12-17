'use client'

import { useEffect, useState } from 'react'
import { Button, Card } from '@/components/ui'
import { GrownUpPrompt } from '@/components/games/GrownUpPrompt'
import { BRAND } from '@/lib/brand'
import { subscriptionRequiredMessage } from '@/lib/billing/messages'
import { manageInstructions, manageSubscriptionUrl, managedHere, storeLabel } from '@/lib/billing/paywall'
import { useGrownUpUnlock } from '@/lib/hooks/useGrownUpUnlock'
import { usePlatform } from '@/lib/native/usePlatform'
import { useBilling } from './BillingProvider'

function formatDate(iso: string | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
}

/**
 * Parents → Subscription: the plan, what's left, Manage, Restore, and the way
 * into the paywall. Stays open when the account is locked (spec: "After the
 * free stories are used"). The parent area is behind ParentPinGate, which is
 * open when no PIN is set, so the outbound Manage link has its own gate here;
 * the paywall gates itself.
 */
export function SubscriptionSettings() {
  const billing = useBilling()
  const { summary, loading } = billing
  const { isNative, platform } = usePlatform()
  const unlock = useGrownUpUnlock()
  const [pendingManage, setPendingManage] = useState<string | null>(null)
  const [manageError, setManageError] = useState<string | null>(null)
  const [findingPortal, setFindingPortal] = useState(false)

  // Leave for the store once the gate is passed. A plain navigation is enough
  // in the native app: Capacitor hands any off-origin URL (not in
  // `allowNavigation`) to the OS instead of loading it in the WebView, so
  // itms-apps:// opens the App Store and the https Play URL opens the Play
  // Store app (Bridge.launchIntent / WebViewDelegationHandler).
  useEffect(() => {
    if (pendingManage && unlock.isUnlocked) {
      window.location.assign(pendingManage)
      setPendingManage(null)
    } else if (pendingManage && !unlock.isPrompting && !unlock.isLoading && !unlock.isUnlocked) {
      setPendingManage(null)
    }
  }, [pendingManage, unlock.isUnlocked, unlock.isPrompting, unlock.isLoading])

  if (loading) {
    return (
      <Card className="p-6">
        <div className="h-6 w-6 animate-spin rounded-full border-4 border-primary-500 border-t-transparent" />
      </Card>
    )
  }
  if (!summary) {
    return (
      <Card className="p-6">
        <p className="mb-3 text-gray-600">We couldn&apos;t load your plan just now.</p>
        <Button variant="outline" onClick={() => void billing.refresh()}>
          Try again
        </Button>
      </Card>
    )
  }

  const { state } = summary
  const expiresOn = state.kind === 'premium' ? formatDate(state.expiresAt) : null
  const boughtHere = state.kind === 'premium' && state.source === 'subscription' && managedHere(state.store, platform)
  // The store's subscription settings in the app; RevenueCat's customer portal
  // (cancel, change card, receipts) for a web subscription on the website.
  const webSubscription = !isNative && boughtHere
  const canManage = boughtHere && (webSubscription || manageSubscriptionUrl(platform) !== null)

  const goManage = (url: string) => {
    if (unlock.isUnlocked) {
      window.location.assign(url)
      return
    }
    setPendingManage(url)
    unlock.requestUnlock()
  }

  const openManage = async () => {
    setManageError(null)
    if (!webSubscription) {
      const url = manageSubscriptionUrl(platform)
      if (url) goManage(url)
      return
    }
    setFindingPortal(true)
    try {
      const url = await billing.webManagementUrl()
      if (url) goManage(url)
      else setManageError("We couldn't find your subscription's page. Use the link in any receipt email.")
    } catch (err) {
      console.warn('[billing] customer portal lookup failed', err)
      setManageError("We couldn't open your subscription's page just now. Please try again.")
    } finally {
      setFindingPortal(false)
    }
  }

  return (
    <Card className="p-6">
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-gray-800">Your plan</h2>
        <span
          className={`rounded-full px-3 py-1 text-sm font-semibold ${
            billing.isPremium ? 'bg-primary-100 text-primary-700' : 'bg-gray-100 text-gray-600'
          }`}
        >
          {billing.isPremium ? 'Premium' : 'Free'}
        </span>
      </div>

      <div className="space-y-2 text-gray-600">
        {billing.optimisticPremium && state.kind !== 'premium' && (
          <p>Your purchase is going through. This page updates in a moment.</p>
        )}

        {state.kind === 'premium' && state.source === 'comp' && (
          <p>
            You have {BRAND.premiumName} as a gift from the {BRAND.productName} team. Nothing renews and there&apos;s
            nothing to manage.
            {expiresOn ? ` It lasts until ${expiresOn}.` : ''}
          </p>
        )}

        {state.kind === 'premium' && state.source === 'subscription' && (
          <>
            <p>
              You&apos;re on {BRAND.premiumName}
              {storeLabel(state.store) ? `, through ${storeLabel(state.store)}` : ''}.
              {expiresOn
                ? state.willRenew === false
                  ? ` It ends on ${expiresOn} and won't renew.`
                  : ` It renews on ${expiresOn}.`
                : ''}
            </p>
            {!boughtHere && <p className="text-sm">{manageInstructions(state.store)}</p>}
          </>
        )}

        {state.kind === 'premium' && (
          <p className="text-sm">
            New stories this month: {summary.storiesThisMonth} of {summary.monthlyCap}.
          </p>
        )}

        {state.kind === 'trial' && (
          <p>
            Free plan: {Math.max(0, state.freeStoriesLimit - state.freeStoriesUsed)} of {state.freeStoriesLimit} free
            stories left. {BRAND.premiumName} unlocks new stories and every reading game.
          </p>
        )}

        {state.kind === 'locked' && <p>{subscriptionRequiredMessage(state.reason)}</p>}
      </div>

      <div className="mt-5 flex flex-col gap-2">
        {!billing.isPremium && (
          <Button onClick={() => billing.openPaywall('settings')}>See {BRAND.premiumName}</Button>
        )}
        {canManage && (
          <Button variant="outline" loading={findingPortal} onClick={() => void openManage()}>
            Manage subscription
          </Button>
        )}
        {manageError && <p className="text-sm text-red-600">{manageError}</p>}
        {isNative && (
          <Button variant="ghost" disabled={billing.busy} onClick={() => void billing.restore()}>
            Restore purchases
          </Button>
        )}
      </div>

      {!isNative && (
        <p className="mt-4 text-xs text-gray-500">
          {billing.canPurchaseHere
            ? `Subscribe here or in the ${BRAND.productName} app on iPhone, iPad or Android. One subscription covers this account everywhere.`
            : `Subscriptions are bought and managed in the ${BRAND.productName} app on iPhone, iPad or Android. One subscription covers this account everywhere, the web included.`}
        </p>
      )}

      <GrownUpPrompt
        unlock={unlock}
        purpose={webSubscription ? 'manage your subscription' : "open your store's subscription settings"}
      />
    </Card>
  )
}
