'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui'
import { GrownUpPrompt } from '@/components/games/GrownUpPrompt'
import { BRAND } from '@/lib/brand'
import { isFairUseCap, paywallCopy } from '@/lib/billing/paywall'
import type { PaywallRequest } from '@/lib/billing/paywallEvents'
import {
  offerLine,
  offersTrial,
  purchaseLabel,
  type BillingPeriod,
  type PremiumOffer,
} from '@/lib/billing/premiumOffer'
import { APP_STORE_SEARCH_HINT, APP_STORE_URL, PLAY_STORE_URL } from '@/lib/billing/storeLinks'
import { useGrownUpUnlock } from '@/lib/hooks/useGrownUpUnlock'
import { usePlatform } from '@/lib/native/usePlatform'
import { useBilling } from './BillingProvider'
import { SubscriptionTerms } from './SubscriptionTerms'

type Step = 'kid' | 'gate' | 'parent'

/** Surfaces whose own UI already asked for a grown-up. */
const SKIPS_KID_STEP: ReadonlySet<PaywallRequest['surface']> = new Set(['settings', 'game'])

/**
 * The one paywall, opened through BillingProvider (never mounted twice).
 *
 * 1. `kid`: what the child sees first. A friendly "ask a grown-up", never a
 *    price. Skipped from Settings (the parent is already there) and from a
 *    locked game card, which already said it (SKIPS_KID_STEP).
 * 2. `gate`: the parental gate (Parent PIN, or the multiplication question
 *    without one), required before any purchase UI or outbound link (App
 *    Store Review Guidelines 1.3 / 5.1.4). Skipped when the PIN was already
 *    entered this session.
 * 3. `parent`: in the app, the store's own prices and trials, Subscribe,
 *    Restore and the 3.1.2 terms. On the website with web checkout configured
 *    (spec Phase 6), the same offer sold through RevenueCat Billing (Stripe),
 *    with the web terms. On the website without it, "subscribe in the app"
 *    (the v1 behaviour, spec D4). The app never shows the web checkout or a
 *    link to it (Guideline 3.1.1; Play's payments policy), and the website
 *    never shows the app's in-app purchase: BillingProvider picks the channel,
 *    and this file is the one branch.
 *
 * A fair-use cap (a subscriber's daily or monthly limit) has nothing to buy:
 * it stops at step 1 with the message.
 */
export function PaywallSheet({ request, onClose }: { request: PaywallRequest; onClose: () => void }) {
  const billing = useBilling()
  const { isNative, platform } = usePlatform()
  const unlock = useGrownUpUnlock()
  const capped = request.reason !== null && isFairUseCap(request.reason)
  const [step, setStep] = useState<Step>(SKIPS_KID_STEP.has(request.surface) && !capped ? 'gate' : 'kid')
  const asked = useRef(false)
  const copy = paywallCopy(request.reason, BRAND.premiumName)

  // The gate: skip it when already unlocked; otherwise raise it once, and
  // treat a cancelled prompt as "not now".
  useEffect(() => {
    if (step !== 'gate' || unlock.isLoading) return
    if (unlock.isUnlocked) {
      setStep('parent')
      return
    }
    if (!asked.current) {
      asked.current = true
      unlock.requestUnlock()
    } else if (!unlock.isPrompting) {
      onClose()
    }
  }, [step, unlock, onClose])

  // Bought (or restored) while open: the surface underneath unlocks by itself.
  useEffect(() => {
    if (billing.isPremium && !capped) onClose()
  }, [billing.isPremium, capped, onClose])

  if (step === 'gate') return <GrownUpPrompt unlock={unlock} purpose="see subscription options" />

  // RevenueCat's web checkout opens its own full-page dialog: step aside while it's up.
  const checkoutOpen = !isNative && billing.busy

  return (
    <div
      className={`fixed inset-0 z-40 flex items-end justify-center bg-black/60 sm:items-center sm:p-4 ${checkoutOpen ? 'hidden' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="paywall-title"
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-3xl">
        {step === 'kid' ? (
          <KidStep
            title={copy.kidTitle}
            body={copy.kidBody}
            capped={capped}
            onGrownUp={() => setStep('gate')}
            onClose={onClose}
          />
        ) : billing.canPurchaseHere ? (
          <PurchaseOffer parentBody={copy.parentBody} platform={platform} isNative={isNative} onClose={onClose} />
        ) : (
          <WebOffer parentBody={copy.parentBody} onClose={onClose} />
        )}
      </div>
    </div>
  )
}

function KidStep({
  title,
  body,
  capped,
  onGrownUp,
  onClose,
}: {
  title: string
  body: string
  capped: boolean
  onGrownUp: () => void
  onClose: () => void
}) {
  return (
    <div className="text-center">
      <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-primary-100 to-secondary-100 text-4xl">
        {capped ? '🌟' : '🔒'}
      </div>
      <h2 id="paywall-title" className="mb-2 text-2xl font-bold text-gray-800">
        {title}
      </h2>
      <p className="mb-6 text-gray-600">{body}</p>
      {capped ? (
        <Button className="w-full" size="lg" onClick={onClose}>
          OK
        </Button>
      ) : (
        <div className="space-y-3">
          <Button className="w-full" size="lg" onClick={onGrownUp}>
            I&apos;m a grown-up
          </Button>
          <Button className="w-full" variant="ghost" onClick={onClose}>
            Not now
          </Button>
          <p className="text-sm text-gray-500">Your saved stories are always in the Library.</p>
        </div>
      )}
    </div>
  )
}

function Perks() {
  return (
    <ul className="mb-5 space-y-2">
      {BRAND.premiumPerks.map((perk) => (
        <li key={perk} className="flex gap-2 text-gray-700">
          <span className="text-primary-500" aria-hidden>
            ✓
          </span>
          {perk}
        </li>
      ))}
    </ul>
  )
}

/**
 * The offer where Premium can be bought: the App Store / Google Play in the
 * app, RevenueCat Billing (Stripe) on the website. Prices and trials come from
 * the store itself, never from the catalog.
 */
function PurchaseOffer({
  parentBody,
  platform,
  isNative,
  onClose,
}: {
  parentBody: string
  platform: string
  isNative: boolean
  onClose: () => void
}) {
  const billing = useBilling()
  const { loadOffer } = billing
  const [period, setPeriod] = useState<BillingPeriod>('annual')
  const [offer, setOffer] = useState<PremiumOffer | null | 'loading'>('loading')

  useEffect(() => {
    let cancelled = false
    loadOffer()
      .then((o) => {
        if (cancelled) return
        setOffer(o)
        // Annual is preselected; fall back to monthly when only monthly is on sale.
        if (o && !o.annual && o.monthly) setPeriod('monthly')
      })
      .catch((err: unknown) => {
        console.warn('[billing] loading the offer failed', err)
        if (!cancelled) setOffer(null)
      })
    return () => {
      cancelled = true
    }
  }, [loadOffer])

  // Only the store's own price, in the buyer's currency: never a stand-in on
  // the button that charges them.
  const offerOf = (p: BillingPeriod) => (offer && offer !== 'loading' ? offer[p] : null)
  const unavailable = offer === null || (offer !== 'loading' && !offer.monthly && !offer.annual)
  const label = (p: BillingPeriod) => (p === 'monthly' ? 'Monthly' : 'Yearly')
  const selected = offerOf(period)

  return (
    <div>
      <h2 id="paywall-title" className="mb-2 text-2xl font-bold text-gray-800">
        {BRAND.premiumName}
      </h2>
      <p className="mb-4 text-gray-600">{parentBody}</p>
      <Perks />

      <div role="radiogroup" aria-label="Billing period" className="mb-4 grid grid-cols-2 gap-3">
        {(['monthly', 'annual'] as const).map((p) => {
          const o = offerOf(p)
          return (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={period === p}
              disabled={offer !== 'loading' && !o}
              onClick={() => setPeriod(p)}
              className={`min-h-[4.5rem] rounded-2xl border-2 px-3 py-2 text-center transition-colors disabled:opacity-50 ${
                period === p ? 'border-primary-500 bg-primary-50' : 'border-gray-200 bg-white'
              }`}
            >
              <span className="block font-semibold text-gray-800">{label(p)}</span>
              <span className="block text-sm text-gray-600 tabular-nums">
                {offer === 'loading' ? '…' : o ? offerLine(p, o) : ''}
              </span>
            </button>
          )
        })}
      </div>

      {unavailable && (
        <p className="mb-4 text-sm text-gray-600">
          {BRAND.premiumName} can&apos;t be bought {isNative ? 'on this device' : 'here'} right now. Please try again
          in a little while.
        </p>
      )}

      <Button
        className="mb-2 h-auto min-h-12 w-full whitespace-normal py-3"
        size="lg"
        loading={billing.busy}
        disabled={unavailable || offer === 'loading' || !selected}
        onClick={() => void billing.purchase(period)}
      >
        {purchaseLabel(period, selected)}
      </Button>
      {isNative ? (
        <Button className="mb-4 w-full" variant="ghost" disabled={billing.busy} onClick={() => void billing.restore()}>
          Restore purchases
        </Button>
      ) : (
        <p className="mb-4 text-center text-xs text-gray-500">
          Sales tax is added at checkout where it applies. Already subscribed in the {BRAND.productName} app? That
          covers this account here too: reload this page.
        </p>
      )}

      <SubscriptionTerms platform={platform} trial={offer !== 'loading' && offersTrial(offer)} />
      <Button className="mt-4 w-full" variant="outline" onClick={onClose}>
        Not now
      </Button>
    </div>
  )
}

function WebOffer({ parentBody, onClose }: { parentBody: string; onClose: () => void }) {
  return (
    <div>
      <h2 id="paywall-title" className="mb-2 text-2xl font-bold text-gray-800">
        {BRAND.premiumName}
      </h2>
      <p className="mb-4 text-gray-600">{parentBody}</p>
      <Perks />

      <div className="mb-4 rounded-2xl bg-primary-50 p-4">
        <p className="mb-3 font-semibold text-gray-800">Subscribe in the {BRAND.productName} app</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {APP_STORE_URL ? (
            <a
              href={APP_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 rounded-xl bg-gray-900 px-4 py-3 text-center text-sm font-semibold text-white"
            >
              iPhone &amp; iPad: App Store
            </a>
          ) : (
            <p className="flex-1 rounded-xl bg-gray-900 px-4 py-3 text-center text-sm font-semibold text-white">
              iPhone &amp; iPad: {APP_STORE_SEARCH_HINT}
            </p>
          )}
          {PLAY_STORE_URL && (
            <a
              href={PLAY_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 rounded-xl bg-gray-900 px-4 py-3 text-center text-sm font-semibold text-white"
            >
              Android: Google Play
            </a>
          )}
        </div>
      </div>

      <p className="mb-4 text-sm text-gray-600">
        Already subscribed? Sign in to the app with this same account, and Premium works here on the web too. It can
        take a minute to show up; reload this page after subscribing.
      </p>
      <Button className="w-full" variant="outline" onClick={onClose}>
        Close
      </Button>
    </div>
  )
}
