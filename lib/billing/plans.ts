/**
 * Billing constants and the enforcement kill switch.
 *
 * See docs/proposals/app-store-launch-and-subscriptions.md → "Free tier and
 * paywall rules". Pure: no I/O, safe to import from client or server code.
 */

/** RevenueCat entitlement that unlocks everything (Phase 3+). */
export const ENTITLEMENT_ID = 'storybloom_premium'

/** Successful story generations a parent account gets for free, lifetime. */
export const FREE_STORY_LIMIT = 3

/** Free-tier caps on the AI-cost game actions (D3). Enforced from Phase 3. */
export const FREE_GAME_CAPS = {
  pet_portrait: 1,
  scavenger_verify: 20,
} as const

/** Subscriber fair use (D6), per UTC calendar month and per UTC day. */
export const MONTHLY_STORY_CAP = 60
export const DAILY_STORY_CAP = 15

/** Features recorded in `usage_events.feature`. Must match the table's check constraint. */
export type UsageFeature = 'story' | 'pet_portrait' | 'scavenger_verify' | 'ocr'

/**
 * BILLING_ENFORCEMENT:
 * - off:    record usage, never block, log nothing extra (Phase 1 default)
 * - shadow: record usage, never block, log what *would* have been blocked
 * - on:     block over-limit requests with HTTP 402
 */
export type EnforcementMode = 'off' | 'shadow' | 'on'

/**
 * Reads the kill switch. Anything missing or unrecognised means `off`, so a
 * typo in a Vercel env var can never start blocking paying families.
 */
export function getEnforcementMode(
  raw: string | undefined = process.env.BILLING_ENFORCEMENT
): EnforcementMode {
  const value = raw?.trim().toLowerCase()
  if (value === 'shadow' || value === 'on') return value
  return 'off'
}

/**
 * The `p_limits` payload for `reserve_usage`. The limits live here, in app
 * code, rather than in SQL so the rules sit next to the kill switch.
 */
export interface UsageLimits {
  enforce: boolean
  trial_lifetime: number | null
  premium_monthly: number | null
  premium_daily: number | null
}

export function limitsFor(feature: UsageFeature, mode: EnforcementMode): UsageLimits {
  const enforce = mode === 'on'
  switch (feature) {
    case 'story':
      return {
        enforce,
        trial_lifetime: FREE_STORY_LIMIT,
        premium_monthly: MONTHLY_STORY_CAP,
        premium_daily: DAILY_STORY_CAP,
      }
    case 'pet_portrait':
    case 'scavenger_verify':
      return {
        enforce,
        trial_lifetime: FREE_GAME_CAPS[feature],
        premium_monthly: null,
        premium_daily: null,
      }
    case 'ocr':
      // Telemetry only: never capped.
      return { enforce: false, trial_lifetime: null, premium_monthly: null, premium_daily: null }
  }
}
