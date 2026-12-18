/**
 * RevenueCat Billing on the website (spec Phase 6): StoryBloom Premium bought
 * on the web, charged through Stripe with StoryBloom as the seller.
 *
 * Like the app's client (./client.ts), this is only the fast UX path. The
 * RevenueCat webhook writes `subscriptions` (store `rc_billing`), and the
 * server's answer is the only one that grants anything.
 *
 * - Only on the website, never in the native app: the app sells through the
 *   App Store and Google Play only (App Store Guideline 3.1.1, Play's payments
 *   policy). PaywallSheet branches on that; `webBillingAvailable` refuses too.
 * - Off until NEXT_PUBLIC_RC_WEB_API_KEY is set (npm run store:secrets sets it
 *   from RevenueCat), so the code ships before Stripe and RevenueCat Billing
 *   are set up. Without it the web paywall says "subscribe in the app" (v1).
 * - The app user id is ALWAYS the Supabase user id, as in the app: the
 *   webhook keys `subscriptions` on it, and a subscription bought here is
 *   Premium in the app and vice versa.
 * - The SDK (it brings Stripe's checkout) loads on first use, not with every
 *   page.
 */
import { Capacitor } from '@capacitor/core'
import type { Package, Purchases as WebPurchases } from '@revenuecat/purchases-js'
import { ENTITLEMENT_ID, OFFERING_ID } from '@/lib/billing/ids'
import { periodWords, type BillingPeriod, type PremiumOffer } from '@/lib/billing/premiumOffer'

type Sdk = typeof import('@revenuecat/purchases-js')

let sdk: Promise<Sdk> | null = null
let instance: WebPurchases | null = null
let configuredFor: string | null = null
let ready: Promise<WebPurchases> | null = null

/** The RevenueCat Billing public key, or null when web checkout is off. */
export function webBillingKey(): string | null {
  const key = process.env.NEXT_PUBLIC_RC_WEB_API_KEY?.trim()
  return key ? key : null
}

/** The website (not the native app), with web checkout configured. */
export function webBillingAvailable(): boolean {
  return typeof window !== 'undefined' && !Capacitor.isNativePlatform() && webBillingKey() !== null
}

function loadSdk(): Promise<Sdk> {
  sdk ??= import('@revenuecat/purchases-js').catch((err: unknown) => {
    sdk = null
    throw err
  })
  return sdk
}

/** The SDK configured for `userId`, configuring (or switching user) on first use. */
function purchasesFor(userId: string): Promise<WebPurchases> {
  if (!webBillingAvailable()) return Promise.reject(new Error('web_billing_unavailable'))
  if (configuredFor === userId && ready) return ready
  ready = (async () => {
    const { Purchases } = await loadSdk()
    if (Purchases.isConfigured()) {
      instance = Purchases.getSharedInstance()
      if (instance.getAppUserId() !== userId) await instance.changeUser(userId)
    } else {
      instance = Purchases.configure({ apiKey: webBillingKey() as string, appUserId: userId })
    }
    configuredFor = userId
    return instance
  })().catch((err: unknown) => {
    ready = null
    configuredFor = null
    throw err
  })
  return ready
}

async function premiumPackages(purchases: WebPurchases): Promise<Record<BillingPeriod, Package | null> | null> {
  const offerings = await purchases.getOfferings()
  const offering = offerings.all[OFFERING_ID] ?? offerings.current
  if (!offering) return null
  return { monthly: offering.monthly, annual: offering.annual }
}

/**
 * Prices and trials as RevenueCat Billing sells them to this customer (it
 * only lists the trials they're entitled to), or null with nothing to sell.
 */
export async function getWebPremiumOffer(userId: string): Promise<PremiumOffer | null> {
  const packages = await premiumPackages(await purchasesFor(userId))
  if (!packages) return null
  const offer = (pkg: Package | null) =>
    pkg
      ? {
          price: pkg.product.price.formattedPrice,
          freeTrial: periodWords(pkg.product.freeTrialPhase?.periodDuration ?? null),
        }
      : null
  return { monthly: offer(packages.monthly), annual: offer(packages.annual) }
}

export interface WebPurchaseResult {
  status: 'purchased' | 'unavailable'
  /** RevenueCat says Premium is active now. */
  premium: boolean
}

/**
 * Open RevenueCat's checkout (Stripe) for the `period` package. `email` fills
 * in the receipt address (the parent's sign-in email), so they aren't asked
 * again. Cancelling and errors throw (see isWebUserCancelledError).
 */
export async function purchaseWebPremium(
  userId: string,
  period: BillingPeriod,
  email: string | null
): Promise<WebPurchaseResult> {
  const purchases = await purchasesFor(userId)
  const packages = await premiumPackages(purchases)
  const rcPackage = packages?.[period] ?? null
  if (!rcPackage) return { status: 'unavailable', premium: false }
  const { customerInfo } = await purchases.purchase({ rcPackage, ...(email ? { customerEmail: email } : {}) })
  return { status: 'purchased', premium: ENTITLEMENT_ID in customerInfo.entitlements.active }
}

/**
 * RevenueCat's customer portal for this customer's web subscription (cancel,
 * change card, receipts), or null when they have none. For a subscription
 * bought in an app RevenueCat would return the store's page instead; the
 * caller only asks for a web subscription.
 */
export async function getWebManagementUrl(userId: string): Promise<string | null> {
  const info = await (await purchasesFor(userId)).getCustomerInfo()
  return info.managementURL
}

/**
 * purchases-js `ErrorCode.UserCancelledError` (1): the parent closed the
 * checkout. A normal outcome. Checked by shape, so the SDK isn't loaded to
 * answer.
 */
export function isWebUserCancelledError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  return (e as { errorCode?: unknown }).errorCode === 1
}

/** Forget the customer on sign-out (the page also reloads, which drops everything). */
export function logoutWebBilling(): void {
  try {
    instance?.close()
  } catch {
    // Closing is best effort.
  }
  instance = null
  configuredFor = null
  ready = null
}
