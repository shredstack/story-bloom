import { describe, expect, it } from 'vitest'
import type { AccessSummary } from './access'
import {
  effectiveReason,
  featureLock,
  freeStoriesLeft,
  isFairUseCap,
  manageInstructions,
  manageSubscriptionUrl,
  managedHere,
  parseAccessSummary,
  paywallActive,
  paywallCopy,
  storeLabel,
  subscriptionRequiredReason,
} from './paywall'

const summary = (state: AccessSummary['state'], over: Partial<AccessSummary> = {}): AccessSummary => ({
  state,
  storiesThisMonth: 0,
  monthlyCap: 60,
  enforcement: 'on',
  ...over,
})
const trial = (used: number) => summary({ kind: 'trial', freeStoriesUsed: used, freeStoriesLimit: 3 })
const locked = summary({ kind: 'locked', reason: 'free_stories_used' })
const premium = summary({ kind: 'premium', source: 'subscription' })

describe('paywallActive', () => {
  it('is on everywhere under `on`, only in the app under `shadow`, nowhere under `off`', () => {
    expect(paywallActive('on', false)).toBe(true)
    expect(paywallActive('on', true)).toBe(true)
    expect(paywallActive('shadow', true)).toBe(true)
    expect(paywallActive('shadow', false)).toBe(false)
    expect(paywallActive('off', true)).toBe(false)
  })
})

describe('featureLock', () => {
  const web = { isNative: false }
  const app = { isNative: true }

  it('locks nothing before the summary loads, or while a purchase is confirming', () => {
    expect(featureLock(null, 'story', web)).toEqual({ locked: false })
    expect(featureLock(locked, 'story', { isNative: false, optimisticPremium: true })).toEqual({ locked: false })
  })

  it('locks everything for a locked account, with its reason', () => {
    expect(featureLock(locked, 'story', web)).toEqual({ locked: true, reason: 'free_stories_used' })
    expect(featureLock(locked, 'word_quest', web)).toEqual({ locked: true, reason: 'free_stories_used' })
    const lapsed = summary({ kind: 'locked', reason: 'subscription_expired' })
    expect(featureLock(lapsed, 'scavenger_hunt', web)).toEqual({ locked: true, reason: 'subscription_expired' })
  })

  it('shows web families nothing under shadow, while the app shows testers the lock', () => {
    const shadowLocked = { ...locked, enforcement: 'shadow' as const }
    expect(featureLock(shadowLocked, 'story', web)).toEqual({ locked: false })
    expect(featureLock(shadowLocked, 'story', app)).toEqual({ locked: true, reason: 'free_stories_used' })
  })

  it('leaves the free tier open, games included', () => {
    expect(featureLock(trial(2), 'story', web)).toEqual({ locked: false })
    expect(featureLock(trial(2), 'word_rescue', web)).toEqual({ locked: false })
    expect(featureLock(trial(3), 'story', web)).toEqual({ locked: true, reason: 'free_stories_used' })
  })

  it('stops a subscriber at the monthly cap, for stories only', () => {
    const capped = { ...premium, storiesThisMonth: 60 }
    expect(featureLock(capped, 'story', web)).toEqual({ locked: true, reason: 'monthly_cap' })
    expect(featureLock(capped, 'word_quest', web)).toEqual({ locked: false })
    expect(featureLock(premium, 'story', web)).toEqual({ locked: false })
  })
})

describe('freeStoriesLeft', () => {
  it('counts down on the free tier where the paywall shows', () => {
    expect(freeStoriesLeft(trial(1), false)).toBe(2)
    expect(freeStoriesLeft(trial(3), false)).toBe(0)
    expect(freeStoriesLeft({ ...trial(1), enforcement: 'shadow' }, false)).toBeNull()
    expect(freeStoriesLeft({ ...trial(1), enforcement: 'shadow' }, true)).toBe(2)
  })
  it('says nothing for Premium, locked or unknown', () => {
    expect(freeStoriesLeft(premium, false)).toBeNull()
    expect(freeStoriesLeft(locked, false)).toBeNull()
    expect(freeStoriesLeft(null, false)).toBeNull()
  })
})

describe('subscriptionRequiredReason', () => {
  it('reads a 402 body, mapping the Phase 1 name and unknown reasons', () => {
    expect(subscriptionRequiredReason(402, { error: 'subscription_required', reason: 'daily_cap' })).toBe('daily_cap')
    expect(subscriptionRequiredReason(402, { error: 'subscription_required', reason: 'trial_limit' })).toBe('free_stories_used')
    expect(subscriptionRequiredReason(402, { error: 'subscription_required', reason: 'whatever' })).toBe('free_stories_used')
  })
  it('ignores anything that is not a subscription_required 402', () => {
    expect(subscriptionRequiredReason(403, { error: 'subscription_required', reason: 'daily_cap' })).toBeNull()
    expect(subscriptionRequiredReason(402, { error: 'other' })).toBeNull()
    expect(subscriptionRequiredReason(402, null)).toBeNull()
  })
})

describe('effectiveReason', () => {
  it("tells a lapsed subscriber their subscription ended, not that the free stories are used", () => {
    const lapsed = summary({ kind: 'locked', reason: 'subscription_expired' })
    expect(effectiveReason('free_stories_used', lapsed)).toBe('subscription_expired')
    expect(effectiveReason('free_stories_used', trial(3))).toBe('free_stories_used')
    expect(effectiveReason('daily_cap', lapsed)).toBe('daily_cap')
    expect(effectiveReason('free_stories_used', null)).toBe('free_stories_used')
  })
})

describe('copy and links', () => {
  it('has nothing to sell at a fair-use cap', () => {
    expect(isFairUseCap('daily_cap')).toBe(true)
    expect(isFairUseCap('monthly_cap')).toBe(true)
    expect(isFairUseCap('free_stories_used')).toBe(false)
  })

  it('never shows the child a price or a product pitch', () => {
    for (const reason of ['free_stories_used', 'subscription_expired', 'free_limit_reached', 'daily_cap', 'monthly_cap', null] as const) {
      const copy = paywallCopy(reason, 'StoryBloom Premium')
      expect(copy.kidBody).not.toMatch(/\$|Premium|subscri/i)
    }
    expect(paywallCopy('subscription_expired', 'StoryBloom Premium').parentBody).toMatch(/has ended/)
  })

  it('links each platform to its own store settings, and the web to none', () => {
    expect(manageSubscriptionUrl('ios')).toMatch(/^itms-apps:/)
    expect(manageSubscriptionUrl('android')).toMatch(/play\.google\.com/)
    expect(manageSubscriptionUrl('web')).toBeNull()
    expect(storeLabel('app_store')).toBe('the App Store')
    expect(storeLabel('rc_billing')).toBe('the StoryBloom website')
    expect(storeLabel('promotional')).toBeNull()
  })

  it('manages a subscription only where it was bought (Phase 6 adds the website)', () => {
    expect(managedHere('app_store', 'ios')).toBe(true)
    expect(managedHere('play_store', 'android')).toBe(true)
    expect(managedHere('rc_billing', 'web')).toBe(true)
    expect(managedHere('rc_billing', 'ios')).toBe(false)
    expect(managedHere('app_store', 'web')).toBe(false)
    expect(managedHere(undefined, 'web')).toBe(false)
  })

  it('tells an app user where a web subscription is managed, in words with no link', () => {
    const words = manageInstructions('rc_billing')
    expect(words).toMatch(/website/)
    expect(words).not.toMatch(/https?:|\.net|\.com/)
    expect(manageInstructions('play_store')).toMatch(/Google Play/)
    expect(manageInstructions('app_store')).toMatch(/iPhone or iPad/)
  })
})

describe('parseAccessSummary', () => {
  it('round-trips each state', () => {
    for (const s of [trial(1), locked, premium, summary({ kind: 'premium', source: 'comp', expiresAt: '2027-01-01T00:00:00Z' })]) {
      expect(parseAccessSummary(JSON.parse(JSON.stringify(s)))).toEqual(s)
    }
  })
  it('refuses anything else, so a bad response never locks the UI', () => {
    expect(parseAccessSummary(null)).toBeNull()
    expect(parseAccessSummary({ error: 'access_unavailable' })).toBeNull()
    expect(parseAccessSummary({ ...trial(1), enforcement: 'maybe' })).toBeNull()
    expect(parseAccessSummary({ ...locked, state: { kind: 'locked', reason: 'nope' } })).toBeNull()
  })
})
