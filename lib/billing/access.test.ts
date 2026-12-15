import { describe, expect, it, vi } from 'vitest'
import {
  decideAccess,
  evaluateFeature,
  getAccess,
  isCompActive,
  isSubscriptionActive,
  parseAccessFacts,
  requireAccess,
  resolveAccessState,
  summarizeAccess,
  type AccessFacts,
  type AccessReader,
  type StoryCounts,
  type SubscriptionFacts,
} from './access'
import { DAILY_STORY_CAP, FREE_STORY_LIMIT, MONTHLY_STORY_CAP, type EnforcementMode } from './plans'

const NOW = new Date('2026-12-15T12:00:00Z')
const FUTURE = '2027-01-15T12:00:00.000Z'
const PAST = '2026-12-01T00:00:00.000Z'

const stories = (over: Partial<StoryCounts> = {}): StoryCounts => ({
  succeeded: 0,
  inFlight: 0,
  month: 0,
  day: 0,
  ...over,
})

const sub = (over: Partial<SubscriptionFacts> = {}): SubscriptionFacts => ({
  entitlement_id: 'storybloom_premium',
  product_id: 'storybloom_premium_monthly',
  store: 'app_store',
  status: 'active',
  period_start: '2026-12-01T00:00:00.000Z',
  period_end: FUTURE,
  will_renew: true,
  ...over,
})

const facts = (over: Partial<AccessFacts> = {}): AccessFacts => ({
  subscription: null,
  comp: null,
  stories: stories(),
  ...over,
})

describe('isSubscriptionActive', () => {
  it('counts active and grace-period rows until period_end', () => {
    expect(isSubscriptionActive(sub(), NOW)).toBe(true)
    expect(isSubscriptionActive(sub({ status: 'in_grace_period' }), NOW)).toBe(true)
  })

  it('stops at period_end even if the webhook never marked it expired', () => {
    expect(isSubscriptionActive(sub({ period_end: PAST }), NOW)).toBe(false)
    expect(isSubscriptionActive(sub({ period_end: NOW.toISOString() }), NOW)).toBe(false)
  })

  it('keeps a cancelled subscriber (will_renew false) until period_end', () => {
    expect(isSubscriptionActive(sub({ will_renew: false }), NOW)).toBe(true)
    expect(isSubscriptionActive(sub({ will_renew: false, period_end: PAST }), NOW)).toBe(false)
  })

  it('never counts expired, unknown statuses or another entitlement', () => {
    expect(isSubscriptionActive(sub({ status: 'expired' }), NOW)).toBe(false)
    expect(isSubscriptionActive(sub({ status: 'billing_issue' }), NOW)).toBe(false)
    expect(isSubscriptionActive(sub({ entitlement_id: 'something_else' }), NOW)).toBe(false)
    expect(isSubscriptionActive(null, NOW)).toBe(false)
  })

  it('treats a null period_end (non-expiring) as active', () => {
    expect(isSubscriptionActive(sub({ period_end: null }), NOW)).toBe(true)
  })
})

describe('isCompActive', () => {
  it('counts a comp with no expiry or a future one, not an expired one', () => {
    expect(isCompActive({ reason: 'family', expires_at: null }, NOW)).toBe(true)
    expect(isCompActive({ reason: 'tester', expires_at: FUTURE }, NOW)).toBe(true)
    expect(isCompActive({ reason: 'tester', expires_at: PAST }, NOW)).toBe(false)
    expect(isCompActive(null, NOW)).toBe(false)
  })
})

describe('resolveAccessState: trial → locked → premium → lapsed', () => {
  it('a new account is on trial with all free stories', () => {
    expect(resolveAccessState(facts(), NOW)).toEqual({
      kind: 'trial',
      freeStoriesUsed: 0,
      freeStoriesLimit: FREE_STORY_LIMIT,
    })
  })

  it('stays on trial until the last free story succeeds', () => {
    expect(resolveAccessState(facts({ stories: stories({ succeeded: 2, inFlight: 1 }) }), NOW)).toMatchObject({
      kind: 'trial',
      freeStoriesUsed: 2,
    })
  })

  it('locks once the free stories are used', () => {
    expect(resolveAccessState(facts({ stories: stories({ succeeded: 3 }) }), NOW)).toEqual({
      kind: 'locked',
      reason: 'free_stories_used',
    })
  })

  it('a subscription makes a locked account premium, with its details', () => {
    expect(resolveAccessState(facts({ subscription: sub(), stories: stories({ succeeded: 10 }) }), NOW)).toEqual({
      kind: 'premium',
      source: 'subscription',
      productId: 'storybloom_premium_monthly',
      store: 'app_store',
      expiresAt: FUTURE,
      willRenew: true,
    })
  })

  it('a lapsed subscriber is locked as subscription_expired', () => {
    const lapsed = facts({ subscription: sub({ status: 'expired', period_end: PAST }), stories: stories({ succeeded: 10 }) })
    expect(resolveAccessState(lapsed, NOW)).toEqual({ kind: 'locked', reason: 'subscription_expired' })
  })

  it('a subscriber whose period ended without an EXPIRATION event is lapsed too', () => {
    const stale = facts({ subscription: sub({ period_end: PAST }), stories: stories({ succeeded: 5 }) })
    expect(resolveAccessState(stale, NOW)).toEqual({ kind: 'locked', reason: 'subscription_expired' })
  })

  it('a lapsed subscriber with free stories left is back on trial (as reserve_usage counts them)', () => {
    const early = facts({ subscription: sub({ status: 'expired', period_end: PAST }), stories: stories({ succeeded: 1 }) })
    expect(resolveAccessState(early, NOW)).toMatchObject({ kind: 'trial', freeStoriesUsed: 1 })
  })
})

describe('resolveAccessState: comps', () => {
  it('an open-ended comp is premium', () => {
    expect(
      resolveAccessState(facts({ comp: { reason: 'family', expires_at: null }, stories: stories({ succeeded: 9 }) }), NOW)
    ).toEqual({ kind: 'premium', source: 'comp' })
  })

  it('a dated comp is premium until it expires, and says when', () => {
    expect(resolveAccessState(facts({ comp: { reason: 'tester', expires_at: FUTURE } }), NOW)).toEqual({
      kind: 'premium',
      source: 'comp',
      expiresAt: FUTURE,
    })
  })

  it('an expired comp falls back to the free-tier count', () => {
    expect(
      resolveAccessState(facts({ comp: { reason: 'tester', expires_at: PAST }, stories: stories({ succeeded: 3 }) }), NOW)
    ).toEqual({ kind: 'locked', reason: 'free_stories_used' })
    expect(resolveAccessState(facts({ comp: { reason: 'tester', expires_at: PAST } }), NOW)).toMatchObject({
      kind: 'trial',
    })
  })

  it('an active subscription wins over a comp', () => {
    expect(
      resolveAccessState(facts({ subscription: sub(), comp: { reason: 'family', expires_at: null } }), NOW)
    ).toMatchObject({ kind: 'premium', source: 'subscription' })
  })

  it('a comp covers a lapsed subscription', () => {
    expect(
      resolveAccessState(
        facts({ subscription: sub({ status: 'expired', period_end: PAST }), comp: { reason: 'support', expires_at: null } }),
        NOW
      )
    ).toEqual({ kind: 'premium', source: 'comp' })
  })
})

describe('evaluateFeature: free tier and fair-use caps', () => {
  const premium = resolveAccessState(facts({ subscription: sub() }), NOW)
  const trial = resolveAccessState(facts(), NOW)

  it('a locked account gets nothing paywalled, with its lock reason', () => {
    const locked = resolveAccessState(facts({ stories: stories({ succeeded: 3 }) }), NOW)
    expect(evaluateFeature(locked, stories({ succeeded: 3 }), 'word_quest')).toEqual({
      allowed: false,
      reason: 'free_stories_used',
    })
    expect(evaluateFeature(locked, stories({ succeeded: 3 }), 'ocr')).toMatchObject({ allowed: false })
  })

  it('trial: games are open; a story counts in-flight generations against the free 3', () => {
    expect(evaluateFeature(trial, stories({ succeeded: 2 }), 'pet_chat')).toEqual({ allowed: true })
    expect(evaluateFeature(trial, stories({ succeeded: 2 }), 'story')).toEqual({ allowed: true })
    expect(evaluateFeature(trial, stories({ succeeded: 2, inFlight: 1 }), 'story')).toEqual({
      allowed: false,
      reason: 'free_stories_used',
    })
  })

  it('premium: stories stop at the daily cap, then the monthly cap', () => {
    expect(evaluateFeature(premium, stories({ day: DAILY_STORY_CAP - 1, month: 30 }), 'story')).toEqual({
      allowed: true,
    })
    expect(evaluateFeature(premium, stories({ day: DAILY_STORY_CAP, month: 30 }), 'story')).toEqual({
      allowed: false,
      reason: 'daily_cap',
    })
    expect(evaluateFeature(premium, stories({ day: 2, month: MONTHLY_STORY_CAP }), 'story')).toEqual({
      allowed: false,
      reason: 'monthly_cap',
    })
  })

  it('premium: the story caps never block games', () => {
    expect(evaluateFeature(premium, stories({ day: 99, month: 99 }), 'scavenger_hunt')).toEqual({ allowed: true })
  })
})

describe('decideAccess: the three enforcement modes', () => {
  const blocked = { allowed: false as const, reason: 'free_stories_used' as const }

  it('off never blocks and never flags', () => {
    expect(decideAccess(blocked, 'off')).toEqual({ kind: 'allow' })
  })
  it('shadow allows but flags what it would have blocked', () => {
    expect(decideAccess(blocked, 'shadow')).toEqual({ kind: 'allow_shadow', reason: 'free_stories_used' })
  })
  it('on blocks', () => {
    expect(decideAccess(blocked, 'on')).toEqual({ kind: 'block', reason: 'free_stories_used' })
  })
  it('an allowed request is allowed in every mode', () => {
    for (const mode of ['off', 'shadow', 'on'] as EnforcementMode[]) {
      expect(decideAccess({ allowed: true }, mode)).toEqual({ kind: 'allow' })
    }
  })
})

describe('summarizeAccess', () => {
  it('carries the month count, the cap and the mode', () => {
    expect(summarizeAccess(facts({ subscription: sub(), stories: stories({ month: 12 }) }), 'shadow', NOW)).toEqual({
      state: expect.objectContaining({ kind: 'premium' }),
      storiesThisMonth: 12,
      monthlyCap: MONTHLY_STORY_CAP,
      enforcement: 'shadow',
    })
  })
})

describe('parseAccessFacts', () => {
  it('reads the RPC payload', () => {
    expect(
      parseAccessFacts({
        subscription: { ...sub(), extra: 1 },
        comp: { reason: 'family', expires_at: null },
        stories: { succeeded: 3, in_flight: 1, month: '4', day: 2 },
      })
    ).toEqual({
      subscription: sub(),
      comp: { reason: 'family', expires_at: null },
      stories: { succeeded: 3, inFlight: 1, month: 4, day: 2 },
    })
  })

  it('treats nulls as no row and rejects a payload without counts', () => {
    expect(parseAccessFacts({ subscription: null, comp: null, stories: {} })).toEqual(facts())
    expect(parseAccessFacts({ subscription: null })).toBeNull()
    expect(parseAccessFacts(null)).toBeNull()
  })
})

describe('requireAccess', () => {
  const USER = '00000000-0000-4000-8000-000000000001'
  const reader = (f: AccessFacts | null): AccessReader & { calls: number } => {
    const r = {
      calls: 0,
      async facts() {
        r.calls++
        return f
      },
    }
    return r
  }
  const locked = facts({ stories: stories({ succeeded: 3 }) })

  it('off: proceeds without reading anything', async () => {
    const r = reader(locked)
    expect(await requireAccess(USER, 'word_quest', { mode: 'off', reader: r })).toBeNull()
    expect(r.calls).toBe(0)
  })

  it('shadow: never blocks, and logs ids and reasons only', async () => {
    const log = vi.fn()
    expect(await requireAccess(USER, 'word_quest', { mode: 'shadow', reader: reader(locked), log, now: () => NOW })).toBeNull()
    expect(log).toHaveBeenCalledWith('[billing:shadow] would block', {
      userId: USER,
      feature: 'word_quest',
      reason: 'free_stories_used',
      access: 'locked',
    })
  })

  it('shadow: an allowed request logs nothing', async () => {
    const log = vi.fn()
    await requireAccess(USER, 'word_quest', { mode: 'shadow', reader: reader(facts()), log, now: () => NOW })
    expect(log).not.toHaveBeenCalled()
  })

  it('on: a locked account gets 402 subscription_required with the reason', async () => {
    const res = await requireAccess(USER, 'pet_chat', { mode: 'on', reader: reader(locked), now: () => NOW })
    expect(res?.status).toBe(402)
    expect(await res?.json()).toEqual({
      error: 'subscription_required',
      reason: 'free_stories_used',
      message: expect.any(String),
    })
  })

  it('on: trial and premium proceed', async () => {
    expect(await requireAccess(USER, 'pet_chat', { mode: 'on', reader: reader(facts()), now: () => NOW })).toBeNull()
    expect(
      await requireAccess(USER, 'pet_chat', { mode: 'on', reader: reader({ ...locked, subscription: sub() }), now: () => NOW })
    ).toBeNull()
  })

  it('on: a lapsed subscriber gets subscription_expired', async () => {
    const lapsed = { ...locked, subscription: sub({ status: 'expired', period_end: PAST }) }
    const res = await requireAccess(USER, 'ocr', { mode: 'on', reader: reader(lapsed), now: () => NOW })
    expect((await res?.json()).reason).toBe('subscription_expired')
  })

  it('unreadable facts: on fails closed with 503, shadow proceeds', async () => {
    expect((await requireAccess(USER, 'ocr', { mode: 'on', reader: reader(null) }))?.status).toBe(503)
    expect(await requireAccess(USER, 'ocr', { mode: 'shadow', reader: reader(null), log: vi.fn() })).toBeNull()
  })

  it('a throwing reader is treated as unreadable', async () => {
    const boom: AccessReader = { facts: () => Promise.reject(new Error('down')) }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await requireAccess(USER, 'ocr', { mode: 'on', reader: boom }))?.status).toBe(503)
    spy.mockRestore()
  })
})

describe('getAccess', () => {
  it('summarizes the facts, or null when they can’t be read', async () => {
    const reader: AccessReader = { facts: async () => facts({ stories: stories({ succeeded: 1, month: 1 }) }) }
    expect(await getAccess('u', { reader, mode: 'off', now: () => NOW })).toEqual({
      state: { kind: 'trial', freeStoriesUsed: 1, freeStoriesLimit: FREE_STORY_LIMIT },
      storiesThisMonth: 1,
      monthlyCap: MONTHLY_STORY_CAP,
      enforcement: 'off',
    })
    expect(await getAccess('u', { reader: { facts: async () => null }, mode: 'on' })).toBeNull()
  })
})
