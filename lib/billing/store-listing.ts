/**
 * Store copy for the subscription, built from `lib/brand.ts` rather than typed
 * into a store console, so a listing can't promise a perk the app has dropped.
 * Client-safe.
 *
 * Apple caps a subscription's display name at 30 characters and its
 * description at 45; Play caps a listing description at 200. The schema in
 * `store-catalog-schema.ts` checks every string against these limits.
 */
import { BRAND } from '@/lib/brand'
import type { StoreGroupKey, StoreProduct } from './store-catalog'

export const APPLE_NAME_MAX = 30
export const APPLE_DESCRIPTION_MAX = 45
export const PLAY_DESCRIPTION_MAX = 200

export interface StoreListing {
  /** Apple display name and Play listing title. */
  name: string
  /** Apple's short description (at most 45 characters). */
  appleDescription: string
  /** Play's listing description (at most 200 characters). */
  playDescription: string
}

/** The customer-facing name of a subscription group (Apple group localization). */
export function groupDisplayName(group: StoreGroupKey): string {
  switch (group) {
    case 'premium':
      return BRAND.premiumName
  }
}

/** The listing for a sold product, identical in every store locale. */
export function storeListing(product: Pick<StoreProduct, 'id' | 'group'>): StoreListing {
  return {
    name: groupDisplayName(product.group),
    appleDescription: BRAND.premiumSummary,
    playDescription: `${BRAND.premiumPerks.join('. ')}.`,
  }
}
