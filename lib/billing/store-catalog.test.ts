import { describe, expect, it } from 'vitest'
import { BRAND } from '@/lib/brand'
import { ENTITLEMENT_ID, OFFERING_ID, PRODUCT_IDS } from './ids'
import {
  STORE_CATALOG,
  catalogUsd,
  marketPrice,
  nativePlatforms,
  soldProduct,
  type SoldStoreProduct,
  type StoreCatalog,
} from './store-catalog'
import { parseStoreCatalog } from './store-catalog-schema'
import {
  APPLE_DESCRIPTION_MAX,
  APPLE_NAME_MAX,
  PLAY_DESCRIPTION_MAX,
  storeListing,
} from './store-listing'

/** A retired product, for the rules that guard legacy products. */
const LEGACY = { id: 'storybloom_old_monthly', group: 'premium', status: 'legacy' } as const

/** A deep copy of the real catalog to break one rule at a time. */
function catalogWith(edit: (c: StoreCatalog) => void): StoreCatalog {
  const copy = structuredClone(STORE_CATALOG) as StoreCatalog
  edit(copy)
  return copy
}

function product(c: StoreCatalog, id: string): SoldStoreProduct {
  const p = c.products.find((x) => x.id === id)
  if (!p || p.status === 'legacy') throw new Error(`no sold ${id}`)
  return p
}

function expectInvalid(c: StoreCatalog, message: RegExp) {
  expect(() => parseStoreCatalog(c)).toThrow(message)
}

describe('the shipped catalog', () => {
  it('passes every rule', () => {
    expect(() => parseStoreCatalog(STORE_CATALOG)).not.toThrow()
  })

  it('pins every product id and status (ids are permanent: rename means a new product)', () => {
    expect(STORE_CATALOG.products.map((p) => `${p.id}:${p.status}`)).toEqual([
      'storybloom_premium_monthly:draft',
      'storybloom_premium_annual:draft',
    ])
  })

  it('sells StoryBloom Premium at $9.99 a month and $69.99 a year (decision D1)', () => {
    expect(catalogUsd(PRODUCT_IDS.monthly)).toBe(9.99)
    expect(catalogUsd(PRODUCT_IDS.annual)).toBe(69.99)
    expect(soldProduct(PRODUCT_IDS.monthly).period).toBe('P1M')
    expect(soldProduct(PRODUCT_IDS.annual).period).toBe('P1Y')
  })

  it('has one group, unlocking the one entitlement the app and webhook read', () => {
    expect(STORE_CATALOG.groups).toEqual([
      { key: 'premium', appleReferenceName: 'StoryBloom Premium', entitlement: ENTITLEMENT_ID },
    ])
  })

  it('has one current offering on the predefined Monthly and Annual slots', () => {
    expect(STORE_CATALOG.offerings).toEqual([
      {
        id: OFFERING_ID,
        current: true,
        packages: [
          { key: '$rc_monthly', product: PRODUCT_IDS.monthly },
          { key: '$rc_annual', product: PRODUCT_IDS.annual },
        ],
      },
    ])
  })

  it('ships for the StoryBloom app, in the US only, in English', () => {
    expect(STORE_CATALOG.appBundleId).toBe('com.shredstack.storybloom')
    expect(STORE_CATALOG.markets).toEqual(['US'])
    expect(STORE_CATALOG.locales).toEqual(['en-US'])
  })

  it('keeps monthly and annual at one service level, with monthly/annual Play base plans', () => {
    const monthly = soldProduct(PRODUCT_IDS.monthly)
    const annual = soldProduct(PRODUCT_IDS.annual)
    expect(monthly.rank).toBe(annual.rank)
    expect([monthly.playBasePlanId, annual.playBasePlanId]).toEqual(['monthly', 'annual'])
  })

  it('has no free trial (the 3 free stories are the trial) and also sells on the web (Phase 6)', () => {
    expect(STORE_CATALOG.products.map((p) => (p.status === 'legacy' ? null : p.freeTrial))).toEqual([null, null])
    expect(STORE_CATALOG.webBilling).toBe(true)
  })

  it('launches iOS-first: Google Play is off until the Android checklist is done (Phase 7)', () => {
    expect(STORE_CATALOG.googlePlay).toBe(false)
    expect(nativePlatforms()).toEqual(['ios'])
    expect(nativePlatforms({ googlePlay: true })).toEqual(['android', 'ios'])
  })

  it('reads a market price through MARKET_PRICE', () => {
    expect(marketPrice(soldProduct(PRODUCT_IDS.annual), 'US')).toBe(69.99)
  })

  it('an unknown or legacy product is an error, not a silent zero', () => {
    expect(() => catalogUsd('storybloom_premium_montly')).toThrow(/no sold product/)
    const withLegacy = catalogWith((c) => c.products.push(LEGACY))
    expect(() => soldProduct('storybloom_old_monthly', withLegacy)).toThrow(/no sold product/)
  })
})

describe('store copy is built from lib/brand.ts', () => {
  it('names each product after the plan', () => {
    expect(storeListing(soldProduct(PRODUCT_IDS.annual)).name).toBe(BRAND.premiumName)
  })

  it('uses the Premium summary on Apple and lists every perk on Play', () => {
    const listing = storeListing(soldProduct(PRODUCT_IDS.monthly))
    expect(listing.appleDescription).toBe(BRAND.premiumSummary)
    for (const perk of BRAND.premiumPerks) expect(listing.playDescription).toContain(perk)
  })

  it('fits every store limit', () => {
    const listing = storeListing(soldProduct(PRODUCT_IDS.monthly))
    expect(listing.name.length).toBeLessThanOrEqual(APPLE_NAME_MAX)
    expect(listing.appleDescription.length).toBeLessThanOrEqual(APPLE_DESCRIPTION_MAX)
    expect(listing.playDescription.length).toBeLessThanOrEqual(PLAY_DESCRIPTION_MAX)
    // The App Store subtitle shares Apple's 30-character name limit.
    expect(BRAND.tagline.length).toBeLessThanOrEqual(30)
  })
})

describe('rules', () => {
  it('rejects a duplicate product id', () => {
    expectInvalid(
      catalogWith((c) => c.products.push(LEGACY, LEGACY)),
      /duplicate product id/
    )
  })

  it('rejects an id neither store accepts', () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.monthly).id = 'Premium-Monthly'
      }),
      /products\.0\.id/
    )
  })

  it('rejects a group other than premium', () => {
    expectInvalid(
      catalogWith((c) => {
        ;(product(c, PRODUCT_IDS.monthly) as { group: string }).group = 'trainer'
      }),
      /products\.0\.group/
    )
  })

  it('rejects a group that unlocks some other entitlement', () => {
    expectInvalid(
      catalogWith((c) => {
        ;(c.groups[0] as { entitlement: string }).entitlement = 'storybloom_pro'
      }),
      /groups\.0\.entitlement/
    )
  })

  it('never prices or edits a legacy product', () => {
    expectInvalid(
      catalogWith((c) =>
        c.products.push({ ...LEGACY, usd: 4.99 } as StoreCatalog['products'][number])
      ),
      /Unrecognized key/
    )
  })

  it('never offers a legacy product', () => {
    expectInvalid(
      catalogWith((c) => {
        c.products.push(LEGACY)
        c.offerings[0]?.packages.push({ key: 'old', product: 'storybloom_old_monthly' })
      }),
      /legacy "storybloom_old_monthly" is never offered/
    )
  })

  it('rejects a package naming an unknown product', () => {
    expectInvalid(
      catalogWith((c) => {
        const pk = c.offerings[0]?.packages[0]
        if (pk) pk.product = 'storybloom_premium_montly'
      }),
      /names unknown/
    )
  })

  it('allows one package per slot and per product in an offering', () => {
    expectInvalid(
      catalogWith((c) =>
        c.offerings[0]?.packages.push({ key: '$rc_monthly', product: PRODUCT_IDS.annual })
      ),
      /repeats a package key/
    )
    expectInvalid(
      catalogWith((c) => c.offerings[0]?.packages.push({ key: 'extra', product: PRODUCT_IDS.monthly })),
      /repeats a product/
    )
  })

  it('keeps the offering on the predefined Monthly and Annual slots', () => {
    expectInvalid(
      catalogWith((c) => {
        const pk = c.offerings[0]?.packages[0]
        if (pk) pk.key = 'monthly'
      }),
      /exactly the \$rc_monthly and \$rc_annual slots/
    )
  })

  it('rejects a slot holding the wrong period', () => {
    expectInvalid(
      catalogWith((c) => {
        const [monthly, annual] = c.offerings[0]?.packages ?? []
        if (monthly && annual) [monthly.product, annual.product] = [annual.product, monthly.product]
      }),
      /slot "\$rc_monthly" holds a P1Y product/
    )
  })

  it('has exactly one current offering, and it is storybloom_premium', () => {
    expectInvalid(
      catalogWith((c) => {
        const offering = c.offerings[0]
        if (offering) offering.current = false
      }),
      /exactly one offering is current/
    )
  })

  it('rejects a period that disagrees with the id', () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.annual).period = 'P1M'
      }),
      /disagrees with its id/
    )
  })

  it('rejects a price with fractions of a cent', () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.monthly).usd = 9.999
      }),
      /at most two decimals/
    )
  })

  it('sells in the US only', () => {
    expectInvalid(
      { ...STORE_CATALOG, markets: ['US', 'CA'] } as unknown as StoreCatalog,
      /markets/
    )
  })

  it("rejects a Canadian price: there's no market for it", () => {
    expectInvalid(
      catalogWith((c) => {
        Object.assign(product(c, PRODUCT_IDS.monthly), { cad: 12.99 })
      }),
      /Unrecognized key/
    )
  })

  it("keeps a plan's monthly and annual at one rank", () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.annual).rank = 2
      }),
      /rank differs/
    )
  })

  it('accepts a price change only on a for_sale product, and only a real change', () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.monthly).priceChange = { from: { usd: 7.99 } }
      }),
      /draft: no priceChange needed/
    )
    expectInvalid(
      catalogWith((c) => {
        const p = product(c, PRODUCT_IDS.monthly)
        p.status = 'for_sale'
        p.priceChange = { from: { usd: p.usd } }
      }),
      /priceChange\.from equals the catalog prices/
    )
    expect(() =>
      parseStoreCatalog(
        catalogWith((c) => {
          const p = product(c, PRODUCT_IDS.monthly)
          p.status = 'for_sale'
          p.priceChange = { from: { usd: 7.99 } }
        })
      )
    ).not.toThrow()
  })

  it("rejects a Play base plan id Play won't accept", () => {
    expectInvalid(
      catalogWith((c) => {
        product(c, PRODUCT_IDS.monthly).playBasePlanId = 'Monthly_Plan'
      }),
      /playBasePlanId/
    )
  })

  it('accepts a free trial every store offers, and nothing else', () => {
    expect(() =>
      parseStoreCatalog(
        catalogWith((c) => {
          product(c, PRODUCT_IDS.monthly).freeTrial = 'P1W'
        })
      )
    ).not.toThrow()
    expectInvalid(
      catalogWith((c) => {
        ;(product(c, PRODUCT_IDS.monthly) as { freeTrial: string }).freeTrial = 'P5D'
      }),
      /freeTrial/
    )
  })

  it('requires the web channel to be stated', () => {
    expectInvalid(
      catalogWith((c) => {
        delete (c as Partial<StoreCatalog>).webBilling
      }),
      /webBilling/
    )
  })

  it('requires the Google Play switch to be stated', () => {
    expectInvalid(
      catalogWith((c) => {
        delete (c as Partial<StoreCatalog>).googlePlay
      }),
      /googlePlay/
    )
  })

  it("rejects a store locale it doesn't list", () => {
    expectInvalid(
      { ...STORE_CATALOG, locales: ['en-US', 'fr-FR'] } as unknown as StoreCatalog,
      /locales/
    )
  })
})
