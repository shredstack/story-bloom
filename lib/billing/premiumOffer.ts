/**
 * What the paywall shows for each Premium package, whichever SDK sold it: the
 * App Store / Play one in the app (lib/revenuecat/purchase.ts) or RevenueCat
 * Billing on the website (lib/revenuecat/web.ts). Pure and client-safe;
 * unit-tested in premiumOffer.test.ts.
 *
 * Every price and trial here comes from the store, never from the catalog: the
 * words next to a purchase button must be what that button charges.
 */

export type BillingPeriod = 'monthly' | 'annual'

export interface PeriodOffer {
  /** The store's own price string, in the buyer's currency (e.g. "$9.99"). */
  price: string
  /**
   * The free trial this customer would get with this package, in words
   * ("1 week"), or null when there's none or they've had it already.
   */
  freeTrial: string | null
}

/** Null for a period the store has nothing to sell. */
export type PremiumOffer = Record<BillingPeriod, PeriodOffer | null>

const UNIT: Record<string, [string, string]> = {
  D: ['day', 'days'],
  W: ['week', 'weeks'],
  M: ['month', 'months'],
  Y: ['year', 'years'],
}

/**
 * An ISO 8601 period as words: "P1W" → "1 week", "P3D" → "3 days". A whole
 * number of weeks in days (Play's "P7D", "P14D") reads as weeks. Null for
 * anything else, so an unexpected value shows no trial rather than a wrong one.
 */
export function periodWords(iso: string | null | undefined): string | null {
  const match = /^P(\d+)([DWMY])$/.exec(iso ?? '')
  if (!match) return null
  let n = Number(match[1])
  let unit = match[2] as keyof typeof UNIT
  if (n <= 0) return null
  if (unit === 'D' && n % 7 === 0) {
    n /= 7
    unit = 'W'
  }
  const [one, many] = UNIT[unit] as [string, string]
  return `${n} ${n === 1 ? one : many}`
}

/** The App Store / Play SDK's intro price, as much of it as this reads. */
export interface NativeIntroPrice {
  price: number
  cycles: number
  period: string
}

/**
 * The free trial an app customer gets, or null. A trial is an intro price of 0
 * for one cycle.
 * - iOS: only when RevenueCat says the customer is eligible. Apple gives a
 *   trial once per subscription group; showing one to someone who had it
 *   already would advertise a price they won't get.
 * - Android: Play only offers the trial offer to customers who qualify, so
 *   its presence is the answer (RevenueCat reports Android as "unknown").
 */
export function nativeFreeTrial(
  intro: NativeIntroPrice | null | undefined,
  opts: { platform: 'ios' | 'android' | string; eligible: boolean | null }
): string | null {
  if (!intro || intro.price !== 0 || intro.cycles !== 1) return null
  if (opts.platform === 'ios' && opts.eligible !== true) return null
  return periodWords(intro.period)
}

const PER: Record<BillingPeriod, string> = { monthly: 'a month', annual: 'a year' }

/** "$9.99 a month", or "1 week free, then $9.99 a month". */
export function offerLine(period: BillingPeriod, offer: PeriodOffer): string {
  const regular = `${offer.price} ${PER[period]}`
  return offer.freeTrial ? `${offer.freeTrial} free, then ${regular}` : regular
}

/** The purchase button's words. */
export function purchaseLabel(period: BillingPeriod, offer: PeriodOffer | null): string {
  if (offer?.freeTrial) return `Start ${offer.freeTrial} free trial`
  const name = period === 'monthly' ? 'monthly' : 'yearly'
  return [`Subscribe ${name}`, offer?.price].filter(Boolean).join(' · ')
}

/** Whether any package on offer carries a trial (the terms then explain trials). */
export function offersTrial(offer: PremiumOffer | null): boolean {
  return !!offer && (!!offer.monthly?.freeTrial || !!offer.annual?.freeTrial)
}
