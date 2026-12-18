/**
 * The paywall's client-side rules. Pure and client-safe; unit-tested in
 * paywall.test.ts. The server's 402 is the real enforcement (lib/billing/access.ts);
 * everything here only decides what the UI shows, so a wrong answer here can
 * at worst show a lock too early or too late, never grant anything.
 *
 * When the paywall UI shows (`paywallActive`):
 * - `on`: everywhere. The server blocks too, so the UI must explain it.
 * - `shadow`: in the native app only. Until launch the only people running the
 *   app are TestFlight and Play testers, so they can test the paywall and the
 *   sandbox purchase while the web, where every real family is, sees nothing
 *   new. (Production stays in `shadow` until launch day; spec Phase 4.)
 * - `off`: nowhere.
 */
import type { AccessBlockReason, AccessSummary, LockedReason } from './access'
import { subscriptionRequiredMessage } from './messages'
import type { EnforcementMode, PaywalledFeature } from './plans'

export function paywallActive(enforcement: EnforcementMode, isNative: boolean): boolean {
  if (enforcement === 'on') return true
  return enforcement === 'shadow' && isNative
}

export type FeatureLock = { locked: false } | { locked: true; reason: AccessBlockReason }

/**
 * Whether the UI should show `feature` as locked. Mirrors the server's
 * evaluateFeature as far as the AccessSummary allows: a locked account is
 * locked everywhere, and a subscriber at the monthly cap can't start a story.
 * (The daily cap and the free game caps aren't in the summary; their 402 opens
 * the paywall when it happens.)
 */
export function featureLock(
  summary: AccessSummary | null,
  feature: PaywalledFeature,
  opts: { isNative: boolean; optimisticPremium?: boolean }
): FeatureLock {
  if (!summary || opts.optimisticPremium) return { locked: false }
  if (!paywallActive(summary.enforcement, opts.isNative)) return { locked: false }
  const { state } = summary
  if (state.kind === 'locked') return { locked: true, reason: state.reason }
  if (feature !== 'story') return { locked: false }
  if (state.kind === 'trial' && state.freeStoriesUsed >= state.freeStoriesLimit) {
    return { locked: true, reason: 'free_stories_used' }
  }
  if (state.kind === 'premium' && summary.storiesThisMonth >= summary.monthlyCap) {
    return { locked: true, reason: 'monthly_cap' }
  }
  return { locked: false }
}

/** Free stories left, for the badge. Null when there's nothing to show. */
export function freeStoriesLeft(summary: AccessSummary | null, isNative: boolean): number | null {
  if (!summary || summary.state.kind !== 'trial') return null
  if (!paywallActive(summary.enforcement, isNative)) return null
  return Math.max(0, summary.state.freeStoriesLimit - summary.state.freeStoriesUsed)
}

const BLOCK_REASONS: readonly AccessBlockReason[] = [
  'free_stories_used',
  'subscription_expired',
  'free_limit_reached',
  'daily_cap',
  'monthly_cap',
]

/** The reason of a 402 `subscription_required` body, or null for any other response. */
export function subscriptionRequiredReason(status: number, body: unknown): AccessBlockReason | null {
  if (status !== 402 || !body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  if (b.error !== 'subscription_required') return null
  // `trial_limit` is the Phase 1 name; read it as the free stories.
  if (b.reason === 'trial_limit') return 'free_stories_used'
  return BLOCK_REASONS.includes(b.reason as AccessBlockReason) ? (b.reason as AccessBlockReason) : 'free_stories_used'
}

/**
 * A lapsed subscriber's story 402 says `free_stories_used` (reserve_usage
 * counts them like anyone else), while the summary knows they had a
 * subscription. Prefer the summary's reason, so the paywall says "your
 * subscription ended", not "you've used your free stories".
 */
export function effectiveReason(reason: AccessBlockReason, summary: AccessSummary | null): AccessBlockReason {
  if (reason === 'free_stories_used' && summary?.state.kind === 'locked') return summary.state.reason
  return reason
}

/** Fair-use caps: a subscriber waits; there's nothing to buy. */
export function isFairUseCap(reason: AccessBlockReason): boolean {
  return reason === 'daily_cap' || reason === 'monthly_cap'
}

export interface PaywallCopy {
  /** Shown to the child, before the grown-up gate. */
  kidTitle: string
  kidBody: string
  /** Shown to the grown-up, after the gate. */
  parentBody: string
}

export function paywallCopy(reason: AccessBlockReason | null, premiumName: string): PaywallCopy {
  switch (reason) {
    case 'daily_cap':
    case 'monthly_cap':
      return {
        kidTitle: 'What a reader!',
        kidBody: subscriptionRequiredMessage(reason),
        parentBody: subscriptionRequiredMessage(reason),
      }
    case 'free_limit_reached':
      return {
        kidTitle: 'Ask a grown-up',
        kidBody: 'This game needs a grown-up to unlock more.',
        parentBody: `You've used everything the free plan includes for this game. ${premiumName} unlocks new stories and every reading game.`,
      }
    case 'subscription_expired':
      return {
        kidTitle: 'Ask a grown-up',
        kidBody: 'A grown-up can unlock new stories and games.',
        parentBody: `Your ${premiumName} subscription has ended. Saved stories are still in the Library. Subscribe again for new stories and every reading game.`,
      }
    case 'free_stories_used':
      return {
        kidTitle: 'Ask a grown-up',
        kidBody: 'You made all your free stories! A grown-up can unlock more.',
        parentBody: `You've used your free stories. Saved stories are still in the Library. ${premiumName} unlocks new stories and every reading game.`,
      }
    default:
      return {
        kidTitle: 'Ask a grown-up',
        kidBody: 'This part is for grown-ups.',
        parentBody: `${premiumName} unlocks new stories and every reading game.`,
      }
  }
}

/** Where a subscriber manages or cancels, for the platform they're on. */
export function manageSubscriptionUrl(platform: 'ios' | 'android' | 'web' | string): string | null {
  if (platform === 'ios') return 'itms-apps://apps.apple.com/account/subscriptions'
  if (platform === 'android') return 'https://play.google.com/store/account/subscriptions'
  return null
}

/** Where the subscription was bought, in words, for Settings. */
export function storeLabel(store: string | undefined): string | null {
  switch (store) {
    case 'app_store':
    case 'mac_app_store':
      return 'the App Store'
    case 'play_store':
      return 'Google Play'
    case 'rc_billing':
      return 'the StoryBloom website'
    default:
      return null
  }
}

/**
 * Whether the subscription can be managed from where the parent is: the
 * App Store from iOS, Google Play from Android, RevenueCat's customer portal
 * from the website. Anywhere else, Settings says where instead (no link).
 */
export function managedHere(store: string | undefined, platform: 'ios' | 'android' | 'web' | string): boolean {
  return (
    (platform === 'ios' && (store === 'app_store' || store === 'mac_app_store')) ||
    (platform === 'android' && store === 'play_store') ||
    (platform === 'web' && store === 'rc_billing')
  )
}

/** Where to manage a subscription bought in `store`, in words (no link). */
export function manageInstructions(store: string | undefined): string {
  switch (store) {
    case 'play_store':
      return 'Manage or cancel it in Google Play: Profile → Payments & subscriptions → Subscriptions.'
    case 'rc_billing':
      // Never a link from the app to the web: only where it's managed, in words.
      return 'You subscribed on the StoryBloom website. Manage or cancel it there (Parents → Subscription), or from the link in any receipt email.'
    default:
      return 'Manage or cancel it on your iPhone or iPad: Settings → your name → Subscriptions.'
  }
}

/** The locked reasons a summary can carry (a type guard for parsing). */
const LOCKED_REASONS: readonly LockedReason[] = ['free_stories_used', 'subscription_expired']

/**
 * Narrows GET /api/billing/access's JSON. Null for anything that isn't the
 * shape, so a malformed or older response never locks the UI.
 */
export function parseAccessSummary(data: unknown): AccessSummary | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Record<string, unknown>
  const enforcement = d.enforcement
  if (enforcement !== 'off' && enforcement !== 'shadow' && enforcement !== 'on') return null
  if (!d.state || typeof d.state !== 'object') return null
  const s = d.state as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const storiesThisMonth = num(d.storiesThisMonth) ?? 0
  const monthlyCap = num(d.monthlyCap) ?? Number.POSITIVE_INFINITY
  let state: AccessSummary['state']
  if (s.kind === 'premium' && (s.source === 'subscription' || s.source === 'comp')) {
    state = {
      kind: 'premium',
      source: s.source,
      ...(str(s.productId) ? { productId: str(s.productId) } : {}),
      ...(str(s.store) ? { store: str(s.store) } : {}),
      ...(str(s.expiresAt) ? { expiresAt: str(s.expiresAt) } : {}),
      ...(typeof s.willRenew === 'boolean' ? { willRenew: s.willRenew } : {}),
    }
  } else if (s.kind === 'trial' && num(s.freeStoriesUsed) !== null && num(s.freeStoriesLimit) !== null) {
    state = { kind: 'trial', freeStoriesUsed: num(s.freeStoriesUsed)!, freeStoriesLimit: num(s.freeStoriesLimit)! }
  } else if (s.kind === 'locked' && LOCKED_REASONS.includes(s.reason as LockedReason)) {
    state = { kind: 'locked', reason: s.reason as LockedReason }
  } else {
    return null
  }
  return { state, storiesThisMonth, monthlyCap, enforcement }
}
