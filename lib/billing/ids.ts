/**
 * Billing identifiers shared by the app, the RevenueCat webhook and the store
 * catalog. Client-safe, and a leaf (no imports): anything that names an
 * entitlement, offering or product takes the id from here, never from a
 * string literal.
 *
 * Store product ids and RevenueCat lookup keys can never be renamed or reused
 * once created, so these are permanent. ids.test.ts pins them, and checks that
 * the SQL fallback in reserve_usage names the same entitlement.
 */

/** The one RevenueCat entitlement: StoryBloom Premium unlocks everything. */
export const ENTITLEMENT_ID = 'storybloom_premium'

/** The one RevenueCat offering, and the project's current one. */
export const OFFERING_ID = 'storybloom_premium'

/** Store product ids (App Store product id = Play subscription id). */
export const PRODUCT_IDS = {
  monthly: 'storybloom_premium_monthly',
  annual: 'storybloom_premium_annual',
} as const

export type ProductId = (typeof PRODUCT_IDS)[keyof typeof PRODUCT_IDS]
