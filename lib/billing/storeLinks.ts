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

export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.shredstack.storybloom'

/** "Search for StoryBloom in the App Store", for when there's no link yet. */
export const APP_STORE_SEARCH_HINT = `Search for ${BRAND.productName} in the App Store`
