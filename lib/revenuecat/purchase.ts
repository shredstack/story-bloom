/**
 * Purchase and restore on top of the RevenueCat Capacitor SDK. Ported from
 * Kivi's src/lib/revenuecat/purchase.ts, with one offering: `storybloom_premium`
 * (RevenueCat's current offering), packages `$rc_monthly` and `$rc_annual`.
 */
import { Capacitor } from '@capacitor/core'
import { Purchases, type PurchasesOffering, type PurchasesPackage } from '@revenuecat/purchases-capacitor'
import { ENTITLEMENT_ID, OFFERING_ID } from '@/lib/billing/ids'
import { nativeFreeTrial, type BillingPeriod, type PeriodOffer, type PremiumOffer } from '@/lib/billing/premiumOffer'
import { purchasesAvailable, whenRevenueCatReady } from './client'

export type { BillingPeriod }

/** RevenueCat's INTRO_ELIGIBILITY_STATUS_ELIGIBLE (a const enum value, inlined to keep this import type-only). */
const INTRO_ELIGIBLE = 2

/** The Premium offering, falling back to the current one; null when there's none. */
export async function getPremiumOffering(): Promise<PurchasesOffering | null> {
  if (!purchasesAvailable() || !(await whenRevenueCatReady())) return null
  const offerings = await Purchases.getOfferings()
  return offerings.all[OFFERING_ID] ?? offerings.current ?? null
}

/**
 * The package for `period`. Falls back to the first package when the
 * predefined slot is empty (a custom package identifier).
 */
export function selectPackage(offering: PurchasesOffering, period: BillingPeriod): PurchasesPackage | null {
  const preferred = period === 'annual' ? offering.annual : offering.monthly
  return preferred ?? offering.availablePackages[0] ?? null
}

/**
 * The package selling `productId`. Play reports `product:base-plan`, so the
 * suffix is ignored.
 */
export function packageForProduct(offering: PurchasesOffering, productId: string): PurchasesPackage | null {
  return (
    offering.availablePackages.find(
      (p) => (p.product.identifier.split(':')[0] ?? p.product.identifier) === productId
    ) ?? null
  )
}

/**
 * Whether this customer can still get each product's introductory offer.
 * iOS only (Android always answers "unknown"; Play filters offers itself).
 * Null per product when RevenueCat can't tell, which shows no trial.
 */
async function iosTrialEligibility(productIds: string[]): Promise<Map<string, boolean | null>> {
  const eligible = new Map<string, boolean | null>()
  if (Capacitor.getPlatform() !== 'ios' || productIds.length === 0) return eligible
  try {
    const result = await Purchases.checkTrialOrIntroductoryPriceEligibility({ productIdentifiers: productIds })
    for (const id of productIds) {
      const status = result[id]?.status
      eligible.set(id, status === undefined ? null : status === INTRO_ELIGIBLE)
    }
  } catch (err) {
    console.warn('[revenuecat] trial eligibility check failed', err)
  }
  return eligible
}

/** The store's own prices (in the buyer's currency) and trials, or null when the store has nothing to sell. */
export async function getNativePremiumOffer(): Promise<PremiumOffer | null> {
  const offering = await getPremiumOffering()
  if (!offering) return null
  const packages = { monthly: offering.monthly, annual: offering.annual }
  const withIntro = Object.values(packages).flatMap((p) => (p?.product.introPrice ? [p.product.identifier] : []))
  const eligibility = await iosTrialEligibility(withIntro)
  const platform = Capacitor.getPlatform()
  const offer = (pkg: PurchasesPackage | null | undefined): PeriodOffer | null =>
    pkg
      ? {
          price: pkg.product.priceString,
          freeTrial: nativeFreeTrial(pkg.product.introPrice, {
            platform,
            eligible: eligibility.get(pkg.product.identifier) ?? null,
          }),
        }
      : null
  return { monthly: offer(packages.monthly), annual: offer(packages.annual) }
}

export interface PurchaseResult {
  status: 'purchased' | 'unavailable'
  /** The store says Premium is active now. */
  premium: boolean
  productId: string | null
}

/**
 * Open the StoreKit / Play sheet for the `period` package. Cancelling and SDK
 * errors throw (see isUserCancelledError); "nothing to sell here" is a result.
 */
export async function purchasePremium(period: BillingPeriod): Promise<PurchaseResult> {
  const offering = await getPremiumOffering()
  const aPackage = offering ? selectPackage(offering, period) : null
  if (!aPackage) return { status: 'unavailable', premium: false, productId: null }
  const { customerInfo } = await Purchases.purchasePackage({ aPackage })
  return {
    status: 'purchased',
    premium: ENTITLEMENT_ID in customerInfo.entitlements.active,
    productId: aPackage.product.identifier,
  }
}

/**
 * Restore earlier purchases (App Store guideline 3.1.1). Throws when the SDK
 * isn't configured: "no previous purchases" would be a claim nobody checked.
 */
export async function restorePremium(): Promise<{ premium: boolean }> {
  if (!purchasesAvailable()) return { premium: false }
  if (!(await whenRevenueCatReady())) throw new Error('revenuecat_not_configured')
  const { customerInfo } = await Purchases.restorePurchases()
  return { premium: ENTITLEMENT_ID in customerInfo.entitlements.active }
}
