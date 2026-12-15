/**
 * Billing constants and the enforcement kill switch.
 *
 * See docs/proposals/app-store-launch-and-subscriptions.md → "Free tier and
 * paywall rules". Pure: no I/O, safe to import from client or server code.
 */

import { ENTITLEMENT_ID } from './ids'

/** RevenueCat entitlement that unlocks everything. Defined in ./ids (one place). */
export { ENTITLEMENT_ID }

/** Successful story generations a parent account gets for free, lifetime. */
export const FREE_STORY_LIMIT = 3

/** Free-tier caps on the AI-cost game actions (D3), counted through reserve_usage. */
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
 * Everything `requireAccess` can gate. A locked account (free stories used, or
 * a lapsed subscription) is blocked from all of them; the counted ones
 * (`story`, `pet_portrait`, `scavenger_verify`) also go through
 * `reserve_usage` for their caps. Deliberately NOT here, so they stay open
 * when locked: the Library (reading, favouriting, deleting, word taps,
 * `speech/say`), the parent area, settings, the account, and saving the end of
 * a game session already in progress. See the spec's "Phase 3 implementation
 * notes" → "Gated routes".
 */
export const PAYWALLED_FEATURES = [
  'story',
  'ocr',
  'pet_portrait',
  'scavenger_verify',
  'scavenger_hunt',
  'pet_chat',
  'speech_transcribe',
  'sentence_shenanigans',
  'word_rescue',
  'word_quest',
] as const
export type PaywalledFeature = (typeof PAYWALLED_FEATURES)[number]

/**
 * BILLING_ENFORCEMENT:
 * - off:    record usage, never block, log nothing extra (the default when unset)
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
  /** The entitlement whose active `subscriptions` row makes the user Premium. */
  premium_entitlement: string
}

export function limitsFor(feature: UsageFeature, mode: EnforcementMode): UsageLimits {
  const enforce = mode === 'on'
  const premium_entitlement = ENTITLEMENT_ID
  switch (feature) {
    case 'story':
      return {
        enforce,
        trial_lifetime: FREE_STORY_LIMIT,
        premium_monthly: MONTHLY_STORY_CAP,
        premium_daily: DAILY_STORY_CAP,
        premium_entitlement,
      }
    case 'pet_portrait':
    case 'scavenger_verify':
      return {
        enforce,
        trial_lifetime: FREE_GAME_CAPS[feature],
        premium_monthly: null,
        premium_daily: null,
        premium_entitlement,
      }
    case 'ocr':
      // Telemetry only: never capped.
      return {
        enforce: false,
        trial_lifetime: null,
        premium_monthly: null,
        premium_daily: null,
        premium_entitlement,
      }
  }
}
