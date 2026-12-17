import Link from 'next/link'
import { BRAND } from '@/lib/brand'
import { LEGAL_ENTITY, LEGAL_PATHS } from '@/lib/legal'

/**
 * Auto-renewing subscription disclosure and the Terms / Privacy links (App
 * Store Review Guideline 3.1.2: the terms and working links must be in the
 * app, next to the purchase button; the store's own sheet isn't enough).
 * Rendered under every purchase button so the wording can't drift. Ported
 * from Kivi's subscription-terms.
 *
 * - `ios` / `android`: the store charges the Apple ID / Google Play account.
 * - `web`: StoryBloom sells it through RevenueCat Billing, charging the card
 *   through Stripe (spec Phase 6); the parent cancels from Parents →
 *   Subscription or the link in any receipt email.
 * - `trial`: when the offer carries a free trial, say when it starts charging.
 */
export function SubscriptionTerms({
  platform,
  trial = false,
}: {
  platform: 'ios' | 'android' | 'web' | string
  trial?: boolean
}) {
  return (
    <div className="space-y-2 text-xs text-gray-500">
      {platform === 'web' ? <WebTerms trial={trial} /> : <StoreTerms platform={platform} trial={trial} />}
      <p>
        <Link href={LEGAL_PATHS.terms} className="underline underline-offset-2">
          Terms of Use
        </Link>{' '}
        ·{' '}
        <Link href={LEGAL_PATHS.privacy} className="underline underline-offset-2">
          Privacy Policy
        </Link>
      </p>
    </div>
  )
}

function StoreTerms({ platform, trial }: { platform: string; trial: boolean }) {
  const account = platform === 'android' ? 'Google Play account' : 'Apple ID'
  const settings = platform === 'android' ? 'Google Play subscriptions' : 'App Store account settings'
  return (
    <>
      <p>
        {BRAND.premiumName} is an auto-renewing subscription, monthly or yearly. Your {account} is charged when you
        confirm the purchase, and again within 24 hours before the end of each period unless you cancel at least 24
        hours before it ends. Manage or cancel anytime in your {settings}.
      </p>
      {trial && (
        <p>
          With a free trial, nothing is charged until the trial ends. Your {account} is charged then unless you cancel
          at least 24 hours before the trial ends. A free trial is for new subscribers only.
        </p>
      )}
    </>
  )
}

function WebTerms({ trial }: { trial: boolean }) {
  return (
    <>
      <p>
        {BRAND.premiumName} is an auto-renewing subscription, monthly or yearly, sold by {LEGAL_ENTITY}. Your card is
        charged when you subscribe, plus any sales tax, and again at the start of each period until you cancel. Cancel
        anytime in Parents → Subscription, or from the link in any receipt email; you keep {BRAND.premiumName} until
        the end of the period you&apos;ve paid for. Payments are processed by Stripe.
      </p>
      {trial && (
        <p>
          With a free trial, nothing is charged until the trial ends. Your card is charged then unless you cancel
          before the trial ends. A free trial is for new subscribers only.
        </p>
      )}
    </>
  )
}
