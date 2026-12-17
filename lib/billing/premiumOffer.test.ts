import { describe, expect, it } from 'vitest'
import { nativeFreeTrial, offerLine, offersTrial, periodWords, purchaseLabel } from './premiumOffer'

describe('periodWords', () => {
  it('reads the trial lengths every store offers', () => {
    expect(periodWords('P3D')).toBe('3 days')
    expect(periodWords('P1W')).toBe('1 week')
    expect(periodWords('P2W')).toBe('2 weeks')
    expect(periodWords('P1M')).toBe('1 month')
    expect(periodWords('P1Y')).toBe('1 year')
  })

  it("reads Play's weeks-in-days as weeks", () => {
    expect(periodWords('P7D')).toBe('1 week')
    expect(periodWords('P14D')).toBe('2 weeks')
  })

  it('shows nothing for a value it does not understand', () => {
    expect(periodWords(null)).toBeNull()
    expect(periodWords('')).toBeNull()
    expect(periodWords('P1W2D')).toBeNull()
    expect(periodWords('P0D')).toBeNull()
  })
})

describe('nativeFreeTrial', () => {
  const week = { price: 0, cycles: 1, period: 'P1W' }

  it('shows an iOS trial only to an eligible customer', () => {
    expect(nativeFreeTrial(week, { platform: 'ios', eligible: true })).toBe('1 week')
    expect(nativeFreeTrial(week, { platform: 'ios', eligible: false })).toBeNull()
    expect(nativeFreeTrial(week, { platform: 'ios', eligible: null })).toBeNull()
  })

  it("trusts Play's offer on Android", () => {
    expect(nativeFreeTrial({ ...week, period: 'P7D' }, { platform: 'android', eligible: null })).toBe('1 week')
  })

  it('treats a paid intro price or several cycles as no free trial', () => {
    expect(nativeFreeTrial({ ...week, price: 0.99 }, { platform: 'ios', eligible: true })).toBeNull()
    expect(nativeFreeTrial({ ...week, cycles: 3 }, { platform: 'ios', eligible: true })).toBeNull()
    expect(nativeFreeTrial(null, { platform: 'ios', eligible: true })).toBeNull()
  })
})

describe('paywall words', () => {
  it('names the price and period, with the trial first when there is one', () => {
    expect(offerLine('monthly', { price: '$9.99', freeTrial: null })).toBe('$9.99 a month')
    expect(offerLine('annual', { price: '$69.99', freeTrial: '1 week' })).toBe('1 week free, then $69.99 a year')
  })

  it('labels the button by what it does', () => {
    expect(purchaseLabel('monthly', { price: '$9.99', freeTrial: null })).toBe('Subscribe monthly · $9.99')
    expect(purchaseLabel('annual', { price: '$69.99', freeTrial: '1 week' })).toBe('Start 1 week free trial')
    expect(purchaseLabel('annual', null)).toBe('Subscribe yearly')
  })

  it('knows when the terms must explain a trial', () => {
    expect(offersTrial(null)).toBe(false)
    expect(offersTrial({ monthly: { price: '$9.99', freeTrial: null }, annual: null })).toBe(false)
    expect(offersTrial({ monthly: null, annual: { price: '$69.99', freeTrial: '3 days' } })).toBe(true)
  })
})
