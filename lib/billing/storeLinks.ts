/**
 * Where the web paywall sends a parent to get the app. Client-safe, a leaf.
 *
 * Kept out of lib/brand.ts on purpose: brand.ts feeds the store listing, so
 * editing it triggers the catalog and release workflows.
 *
 * APP_STORE_ID is the numeric Apple id App Store Connect assigns when the app
 * record is created (runbook step 2; App Information → Apple ID). Until it is
 * set, the web paywall names the App Store without a link. The web paywall
 * only shows under BILLING_ENFORCEMENT=on, which is after launch.
 */
import { BRAND } from '@/lib/brand'

export const APP_STORE_ID: string | null = null

export const APP_STORE_URL: string | null = APP_STORE_ID ? `https://apps.apple.com/app/id${APP_STORE_ID}` : null

/**
 * Whether StoryBloom is live on Google Play production, so a parent following
 * the link can install it. False for the iOS-first launch (spec Phase 7): the
 * web paywall then offers the App Store only, rather than a link to a listing
 * that doesn't exist. Set it true in the last step of the runbook's "Turning on
 * Android" checklist, after the first production rollout, never before
 * `googlePlay` is on in lib/billing/store-catalog.ts (a test checks that).
 */
export const PLAY_STORE_LISTED = false

export const PLAY_STORE_URL: string | null = PLAY_STORE_LISTED
  ? 'https://play.google.com/store/apps/details?id=com.shredstack.storybloom'
  : null

/** "Search for StoryBloom in the App Store", for when there's no link yet. */
export const APP_STORE_SEARCH_HINT = `Search for ${BRAND.productName} in the App Store`
