import Link from 'next/link'
import { BRAND } from '@/lib/brand'
import { LEGAL_PATHS } from '@/lib/legal'

/**
 * Auto-renewing subscription disclosure and the Terms / Privacy links (App
 * Store Review Guideline 3.1.2: the terms and working links must be in the
 * app, next to the purchase button; the store's own sheet isn't enough).
 * Rendered under every purchase button so the wording can't drift. Ported
 * from Kivi's subscription-terms.
 */
export function SubscriptionTerms({ platform }: { platform: 'ios' | 'android' | 'web' | string }) {
  const account = platform === 'android' ? 'Google Play account' : 'Apple ID'
  const settings = platform === 'android' ? 'Google Play subscriptions' : 'App Store account settings'
  return (
    <div className="space-y-2 text-xs text-gray-500">
      <p>
        {BRAND.premiumName} is an auto-renewing subscription, monthly or yearly. Your {account} is charged when you
        confirm the purchase, and again within 24 hours before the end of each period unless you cancel at least 24
        hours before it ends. Manage or cancel anytime in your {settings}.
      </p>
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
