/**
 * The StoryBloom brand: product names and the store-facing copy built from
 * them. Client-safe, and a leaf (no imports).
 *
 * Every store string is built from here, never typed into a store console:
 * - the subscription listing (`lib/billing/store-listing.ts`, applied by `npm run store:sync`)
 * - the App Store name and subtitle (`scripts/store-release/listing.ts`, `npm run store:listing`)
 * - the legal pages (`lib/legal.ts` re-exports the names)
 *
 * Apple caps the app subtitle and a subscription's display name at 30
 * characters and a subscription description at 45; Play caps a subscription
 * description at 200. The catalog schema and listing tests check every string.
 */
export const BRAND = {
  /** App name in both stores, and the product name on every page. */
  productName: 'StoryBloom',
  /** The one subscription: the `storybloom_premium` entitlement and group. */
  premiumName: 'StoryBloom Premium',
  /** App Store subtitle (at most 30 characters). */
  tagline: 'Stories made for your reader',
  /** Production site the native shell loads. */
  siteUrl: 'https://story-bloom.shredstack.net',
  /** One-line summary of Premium: Apple's subscription description (at most 45 characters). */
  premiumSummary: 'New stories and every reading game',
  /**
   * What Premium unlocks, in the order a listing shows them. Play's
   * subscription description joins them. Keep each true of the app today: the
   * gates are in lib/billing/plans.ts (PAYWALLED_FEATURES).
   */
  premiumPerks: [
    'New personalized stories every day',
    'Every reading game',
    'Pet portraits and photo hunts',
    'Read-aloud and worksheet scanning',
  ],
} as const
