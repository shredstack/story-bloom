import { describe, expect, it } from 'vitest'
import { parseResetArgs, resetPlan } from '../reset-demo-account'

const NOW = new Date('2026-12-15T12:00:00Z')
const USER = '11111111-2222-4333-8444-555555555555'

describe('parseResetArgs', () => {
  it('needs an env file and exactly one target', () => {
    expect(() => parseResetArgs(['--email', 'a@b.co'])).toThrow(/--env-file is required/)
    expect(() => parseResetArgs(['--env-file', 'x'])).toThrow(/exactly one/)
    expect(() => parseResetArgs(['--env-file', 'x', '--email', 'a@b.co', '--user', USER])).toThrow(/exactly one/)
  })

  it('refuses unknown options and malformed targets', () => {
    expect(() => parseResetArgs(['--env-file', 'x', '--email', 'a@b.co', '--all'])).toThrow(/unknown option/)
    expect(() => parseResetArgs(['--env-file', 'x', '--user', 'nope'])).toThrow(/UUID/)
    expect(() => parseResetArgs(['--env-file', 'x', '--email', 'nope'])).toThrow(/email/)
  })

  it('is a dry run unless --apply, and normalises the target', () => {
    expect(parseResetArgs(['--env-file', 'x', '--email', ' Demo@Example.com '.trim()])).toEqual({
      envFile: 'x',
      target: { kind: 'email', email: 'demo@example.com' },
      apply: false,
    })
    expect(parseResetArgs(['--env-file', 'x', '--user', USER.toUpperCase(), '--apply'])).toEqual({
      envFile: 'x',
      target: { kind: 'user', userId: USER },
      apply: true,
    })
  })
})

describe('resetPlan', () => {
  const none = { usageByFeature: {}, comp: null, subscription: null }

  it('has nothing to do for an unused account', () => {
    const plan = resetPlan(USER, none, NOW)
    expect(plan.rows).toBe(0)
    expect(plan.lines[0]).toMatch(/already unused/)
    expect(plan.warnings).toEqual([])
  })

  it('counts every row it deletes, by feature', () => {
    const plan = resetPlan(USER, { ...none, usageByFeature: { story: 3, pet_portrait: 1, ocr: 0 } }, NOW)
    expect(plan.rows).toBe(4)
    expect(plan.lines[0]).toContain('story: 3, pet_portrait: 1')
    expect(plan.lines[0]).not.toContain('ocr')
  })

  it('warns when a comp or an active subscription would hide the paywall', () => {
    const plan = resetPlan(
      USER,
      {
        usageByFeature: { story: 3 },
        comp: { reason: 'family', expires_at: null },
        subscription: {
          entitlement_id: 'storybloom_premium',
          product_id: 'storybloom_premium_monthly',
          store: 'app_store',
          status: 'active',
          period_start: '2026-12-15T11:00:00Z',
          period_end: '2026-12-15T13:00:00Z',
          will_renew: true,
        },
      },
      NOW
    )
    expect(plan.warnings).toHaveLength(2)
    expect(plan.warnings[0]).toMatch(/COMPED/)
    expect(plan.warnings[1]).toMatch(/active subscription/)
  })

  it('says nothing about an expired comp or subscription', () => {
    const plan = resetPlan(
      USER,
      {
        usageByFeature: { story: 3 },
        comp: { reason: 'tester', expires_at: '2026-12-01T00:00:00Z' },
        subscription: {
          entitlement_id: 'storybloom_premium',
          product_id: null,
          store: 'app_store',
          status: 'expired',
          period_start: null,
          period_end: '2026-12-15T11:00:00Z',
          will_renew: false,
        },
      },
      NOW
    )
    expect(plan.warnings).toEqual([])
  })
})
