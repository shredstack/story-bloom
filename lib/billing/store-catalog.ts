/**
 * The store catalog: the subscription group, products, entitlement and
 * offering StoryBloom sells, in one typed place. `npm run store:sync` checks
 * App Store Connect, Play and RevenueCat against it and applies the difference
 * (docs/runbooks/app-store-launch-setup.md). Client-safe: facts only, no secrets.
 *
 * Ported from KiviWellness's catalog, minus its second group, its Canadian
 * prices and its Pro and trainer rules. Ids come from `ids.ts`, so the
 * webhook, `plans.ts` and the stores name the same entitlement and products.
 * The store copy is built from `lib/brand.ts` in `store-listing.ts`, and the
 * rules are checked in `store-catalog-schema.ts`.
 */

import { ENTITLEMENT_ID, OFFERING_ID, PRODUCT_IDS } from './ids'

/** Store listing languages. Every group and product carries the same copy in each. */
export const STORE_LOCALES = ['en-US'] as const
export type StoreLocale = (typeof STORE_LOCALES)[number]

/**
 * Where the subscription is sold (decision D7: the United States only at
 * launch). Every product carries an exact price for each market, identical in
 * both stores; no other territory is available.
 *
 * Adding a market: add it here, add its price field to `MarketPrices` and its
 * row to `MARKET_PRICE`, then follow the type errors through
 * scripts/store-sync (each one is a `Record<StoreMarket, …>`).
 */
export const STORE_MARKETS = ['US'] as const
export type StoreMarket = (typeof STORE_MARKETS)[number]

/** A price in each market's own currency. */
export interface MarketPrices {
  usd: number
}

/** Each market's currency, and which `MarketPrices` field holds its price. */
export const MARKET_PRICE: Record<
  StoreMarket,
  { currency: string; field: keyof MarketPrices }
> = {
  US: { currency: 'USD', field: 'usd' },
}

/** A product's price in one market. */
export function marketPrice(prices: MarketPrices, market: StoreMarket): number {
  return prices[MARKET_PRICE[market].field]
}

export type StorePeriod = 'P1M' | 'P1Y'

/**
 * A free trial's length (ISO 8601), the same in every store. Only the lengths
 * Apple, Play and RevenueCat Billing all offer. Each store gives a trial once
 * per customer: Apple per subscription group, Play per app (the sync targets
 * the offer at "any subscription in the app"), RevenueCat Billing per its
 * product's eligibility setting.
 */
export const STORE_TRIALS = ['P3D', 'P1W', 'P2W', 'P1M'] as const
export type StoreTrial = (typeof STORE_TRIALS)[number]

/**
 * - `draft`: nobody pays yet; the sync sets and changes the price freely.
 * - `for_sale`: on sale; a price change needs `priceChange: { from }` naming today's live price.
 * - `legacy`: sold before, kept for its subscribers; never created, edited, priced or offered.
 */
export type StoreProductStatus = 'draft' | 'for_sale' | 'legacy'

export type StoreGroupKey = 'premium'

export interface StoreGroup {
  key: StoreGroupKey
  /** App Store Connect reference name (internal). */
  appleReferenceName: string
  /** The RevenueCat entitlement every product in the group unlocks. */
  entitlement: typeof ENTITLEMENT_ID
}

interface StoreProductBase {
  /** Permanent in both stores. A unit test pins every id; rename = new product. */
  id: string
  group: StoreGroupKey
}

export interface SoldStoreProduct extends StoreProductBase, MarketPrices {
  status: 'draft' | 'for_sale'
  period: StorePeriod
  /** Apple `groupLevel`: 1 is the highest service level. Monthly and annual of one plan share a level. */
  rank: number
  /** Play base plan id (lower-case letters, digits, hyphens). */
  playBasePlanId: string
  /** Repo path of the App Review screenshot; null until one is added (the plan lists it as missing). */
  reviewScreenshot: string | null
  /**
   * A free trial for new subscribers, or null for none (decision: no trial at
   * launch; the 3 free stories are the trial). Setting one is a catalog edit:
   * the sync creates Apple's introductory offer and Play's offer in each
   * market. RevenueCat Billing (web) fixes a product's trial when the product
   * is created, so changing it there means a new web product (the plan says so).
   */
  freeTrial: StoreTrial | null
  /**
   * Required on a `for_sale` product whose price changes: today's live prices,
   * so a stale acknowledgement can't slip through. Remove after merge.
   */
  priceChange?: { from: MarketPrices }
}

export interface LegacyStoreProduct extends StoreProductBase {
  status: 'legacy'
}

export type StoreProduct = SoldStoreProduct | LegacyStoreProduct

export interface StorePackage {
  /** RevenueCat package lookup key. `$rc_monthly` / `$rc_annual` are the predefined slots. */
  key: string
  product: string
}

export interface StoreOffering {
  id: string
  /** RevenueCat's current offering; exactly one. */
  current: boolean
  packages: StorePackage[]
}

export interface StoreCatalog {
  /** iOS bundle id, which is also the Play package name. */
  appBundleId: string
  locales: readonly StoreLocale[]
  markets: readonly StoreMarket[]
  /**
   * Also sell on the website, through RevenueCat Billing (Stripe; spec Phase 6).
   * The web products use the same ids, prices and trial as the app's. True
   * makes the sync plan them (RevenueCat's API can't create them, so creating
   * one is a manual step it spells out) and attach them to the entitlement and
   * the offering. The website only shows a checkout once
   * NEXT_PUBLIC_RC_WEB_API_KEY is set, so this can be true before then.
   */
  webBilling: boolean
  /**
   * Sell in the Android app through Google Play (spec Phase 7). False is the
   * iOS-first launch: the Play Console isn't set up, so every tool leaves
   * Google alone instead of failing for want of it.
   * - `store:sync` doesn't read or write Play, even under `--require all`, and
   *   RevenueCat's Play Store app (if any) is left as it is.
   * - `release_native.yml` builds and uploads no Android bundle and writes no
   *   Play listing; `store:listing` and the Play promotion refuse Play.
   * - `launch:check` reports the launch as iOS-only.
   * All the Android code stays and keeps passing its tests, so turning it on
   * is the runbook's "Turning on Android" checklist, then a PR setting this to
   * true: its Store catalog plan comment shows every Play change first.
   * The web paywall's Google Play link is separate (`PLAY_STORE_LISTED` in
   * `storeLinks.ts`): it waits until the app is live on Play production.
   */
  googlePlay: boolean
  groups: StoreGroup[]
  products: StoreProduct[]
  offerings: StoreOffering[]
}

/**
 * App Review screenshot per group: the paywall its products are bought from.
 * Null until the paywall exists (Phase 4); the sync plan lists it as missing,
 * and Apple won't review a subscription without one.
 */
const REVIEW_SCREENSHOTS: Record<StoreGroupKey, string | null> = {
  premium: null,
}

function sold(
  id: string,
  group: StoreGroupKey,
  period: StorePeriod,
  price: MarketPrices,
  rank: number,
  freeTrial: StoreTrial | null = null
): SoldStoreProduct {
  return {
    id,
    group,
    status: 'draft',
    period,
    ...price,
    rank,
    playBasePlanId: period === 'P1M' ? 'monthly' : 'annual',
    reviewScreenshot: REVIEW_SCREENSHOTS[group],
    freeTrial,
  }
}

export const STORE_CATALOG: StoreCatalog = {
  appBundleId: 'com.shredstack.storybloom',
  locales: STORE_LOCALES,
  markets: STORE_MARKETS,
  webBilling: true,
  googlePlay: false,
  groups: [{ key: 'premium', appleReferenceName: 'StoryBloom Premium', entitlement: ENTITLEMENT_ID }],
  products: [
    sold(PRODUCT_IDS.monthly, 'premium', 'P1M', { usd: 9.99 }, 1),
    sold(PRODUCT_IDS.annual, 'premium', 'P1Y', { usd: 69.99 }, 1),
  ],
  offerings: [
    {
      id: OFFERING_ID,
      current: true,
      packages: [
        { key: '$rc_monthly', product: PRODUCT_IDS.monthly },
        { key: '$rc_annual', product: PRODUCT_IDS.annual },
      ],
    },
  ],
}

/** A sold product by id. Throws on an id the catalog doesn't sell, so a typo fails at load. */
export function soldProduct(id: string, catalog: StoreCatalog = STORE_CATALOG): SoldStoreProduct {
  const product = catalog.products.find((p) => p.id === id)
  if (!product || product.status === 'legacy') {
    throw new Error(`Store catalog has no sold product "${id}"`)
  }
  return product
}

export type NativePlatform = 'ios' | 'android'

/** The native apps that sell Premium: iOS always, Android once `googlePlay` is on. */
export function nativePlatforms(catalog: Pick<StoreCatalog, 'googlePlay'> = STORE_CATALOG): NativePlatform[] {
  return catalog.googlePlay ? ['android', 'ios'] : ['ios']
}

/** Why a tool skips Google Play, in one wording everywhere. */
export const GOOGLE_PLAY_OFF =
  'Google Play is off (googlePlay: false in lib/billing/store-catalog.ts; runbook "Turning on Android")'

/** The catalog's US price for a sold product: the app's reference price. */
export function catalogUsd(id: string): number {
  return soldProduct(id).usd
}
