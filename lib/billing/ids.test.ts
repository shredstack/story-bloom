import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENTITLEMENT_ID, OFFERING_ID, PRODUCT_IDS } from './ids'
import { ENTITLEMENT_ID as PLANS_ENTITLEMENT_ID } from './plans'

describe('billing ids', () => {
  // Store and RevenueCat ids can't be renamed: a change here is a new product.
  it('pins every id', () => {
    expect(ENTITLEMENT_ID).toBe('storybloom_premium')
    expect(OFFERING_ID).toBe('storybloom_premium')
    expect(PRODUCT_IDS).toEqual({
      monthly: 'storybloom_premium_monthly',
      annual: 'storybloom_premium_annual',
    })
  })

  it('is the entitlement plans.ts exports', () => {
    expect(PLANS_ENTITLEMENT_ID).toBe(ENTITLEMENT_ID)
  })

  it("matches reserve_usage's SQL fallback entitlement", () => {
    const dir = join(__dirname, '../../supabase/migrations')
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) => readFileSync(join(dir, f), 'utf8').includes('function public.reserve_usage('))
      .pop()
    expect(latest).toBeDefined()
    const sql = readFileSync(join(dir, latest!), 'utf8')
    const fallback = /'premium_entitlement', ''\), '([a-z_]+)'\)/.exec(sql)?.[1]
    expect(fallback).toBe(ENTITLEMENT_ID)
  })
})
