/**
 * The store catalog's rules, checked before any network call
 * (`parseStoreCatalog`). Each rule exists because breaking it breaks a purchase
 * or a subscriber: see docs/proposals/app-store-launch-and-subscriptions.md.
 *
 * Ported from KiviWellness, minus its Pro and trainer rules (StoryBloom sells
 * one plan).
 */
import { z } from 'zod'
import { ENTITLEMENT_ID, OFFERING_ID } from './ids'
import {
  STORE_LOCALES,
  STORE_MARKETS,
  STORE_TRIALS,
  type StoreCatalog,
  type StorePeriod,
} from './store-catalog'
import {
  APPLE_DESCRIPTION_MAX,
  APPLE_NAME_MAX,
  PLAY_DESCRIPTION_MAX,
  groupDisplayName,
  storeListing,
} from './store-listing'

/** Play's product id rule, which also satisfies Apple's. */
const PRODUCT_ID = /^[a-z0-9][a-z0-9_.]{0,39}$/
/** Play's base plan id rule (RFC 1034 label). */
const BASE_PLAN_ID = /^[a-z0-9][a-z0-9-]{0,62}$/
/** RevenueCat's predefined package slots the paywall reads. */
export const PERIOD_SLOTS: ReadonlyMap<string, StorePeriod> = new Map([
  ['$rc_monthly', 'P1M'],
  ['$rc_annual', 'P1Y'],
])

const price = z
  .number()
  .positive()
  .refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, 'at most two decimals')

const prices = { usd: price }

const GROUP_KEYS = ['premium'] as const

const productBase = { id: z.string().regex(PRODUCT_ID), group: z.enum(GROUP_KEYS) }

const soldProduct = z
  .object({
    ...productBase,
    status: z.enum(['draft', 'for_sale']),
    period: z.enum(['P1M', 'P1Y']),
    ...prices,
    rank: z.number().int().min(1),
    playBasePlanId: z.string().regex(BASE_PLAN_ID),
    reviewScreenshot: z.string().min(1).nullable(),
    freeTrial: z.enum(STORE_TRIALS).nullable(),
    priceChange: z
      .object({ from: z.object(prices).strict() })
      .strict()
      .optional(),
  })
  .strict()

const legacyProduct = z.object({ ...productBase, status: z.literal('legacy') }).strict()

const catalogShape = z
  .object({
    appBundleId: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/),
    locales: z.array(z.enum(STORE_LOCALES)).min(1),
    markets: z.array(z.enum(STORE_MARKETS)).min(1),
    webBilling: z.boolean(),
    googlePlay: z.boolean(),
    groups: z
      .array(
        z
          .object({
            key: z.enum(GROUP_KEYS),
            appleReferenceName: z.string().min(1).max(64),
            entitlement: z.literal(ENTITLEMENT_ID),
          })
          .strict()
      )
      .min(1),
    products: z.array(z.discriminatedUnion('status', [soldProduct, legacyProduct])).min(1),
    offerings: z.array(
      z
        .object({
          id: z.string().min(1),
          current: z.boolean(),
          packages: z
            .array(z.object({ key: z.string().min(1), product: z.string().min(1) }).strict())
            .min(1),
        })
        .strict()
    ),
  })
  .strict()

type Issue = (message: string, path?: (string | number)[]) => void

function samePrices(a: { usd: number }, b: { usd: number }): boolean {
  return a.usd === b.usd
}

function checkProducts(catalog: StoreCatalog, issue: Issue) {
  const groupKeys = new Set(catalog.groups.map((g) => g.key))
  const seen = new Set<string>()
  catalog.products.forEach((p, i) => {
    const path = ['products', i]
    if (seen.has(p.id)) issue(`duplicate product id "${p.id}"`, path)
    seen.add(p.id)
    if (!groupKeys.has(p.group)) issue(`"${p.id}" names unknown group "${p.group}"`, path)

    if (p.status === 'legacy') return

    const suffixPeriod = p.id.endsWith('_monthly')
      ? 'P1M'
      : p.id.endsWith('_annual')
        ? 'P1Y'
        : null
    if (suffixPeriod !== p.period) issue(`"${p.id}" period ${p.period} disagrees with its id`, path)

    if (p.priceChange) {
      const { from } = p.priceChange
      if (p.status !== 'for_sale') issue(`"${p.id}" is ${p.status}: no priceChange needed`, path)
      else if (samePrices(from, p)) {
        issue(`"${p.id}" priceChange.from equals the catalog prices`, path)
      }
    }

    const listing = storeListing(p)
    if (listing.name.length < 2 || listing.name.length > APPLE_NAME_MAX) {
      issue(`"${p.id}" name "${listing.name}" must be 2–${APPLE_NAME_MAX} characters`, path)
    }
    if (listing.appleDescription.length > APPLE_DESCRIPTION_MAX) {
      issue(`"${p.id}" Apple description exceeds ${APPLE_DESCRIPTION_MAX} characters`, path)
    }
    if (listing.playDescription.length > PLAY_DESCRIPTION_MAX) {
      issue(`"${p.id}" Play description exceeds ${PLAY_DESCRIPTION_MAX} characters`, path)
    }
  })

  // Apple: a plan's monthly and annual share one service level.
  const rankByPlan = new Map<string, number>()
  for (const p of catalog.products) {
    if (p.status === 'legacy') continue
    const planKey = `${p.group}:${p.id.replace(/_(monthly|annual)$/, '')}`
    const rank = rankByPlan.get(planKey)
    if (rank !== undefined && rank !== p.rank) issue(`"${p.id}" rank differs from its plan's`)
    rankByPlan.set(planKey, p.rank)
  }
}

function checkGroups(catalog: StoreCatalog, issue: Issue) {
  const keys = catalog.groups.map((g) => g.key)
  if (new Set(keys).size !== keys.length) issue('duplicate group key', ['groups'])
  for (const g of catalog.groups) {
    if (groupDisplayName(g.key).length > APPLE_NAME_MAX) {
      issue(`group "${g.key}" display name is too long`, ['groups'])
    }
  }
}

function checkOfferings(catalog: StoreCatalog, issue: Issue) {
  const byId = new Map(catalog.products.map((p) => [p.id, p]))
  const ids = catalog.offerings.map((o) => o.id)
  if (new Set(ids).size !== ids.length) issue('duplicate offering id', ['offerings'])

  const current = catalog.offerings.filter((o) => o.current)
  if (current.length !== 1 || current[0]?.id !== OFFERING_ID) {
    issue(`exactly one offering is current, and it is "${OFFERING_ID}"`, ['offerings'])
  }

  catalog.offerings.forEach((o, i) => {
    const path = ['offerings', i]
    const keys = o.packages.map((pk) => pk.key)
    const products = o.packages.map((pk) => pk.product)
    if (new Set(keys).size !== keys.length) issue(`"${o.id}" repeats a package key`, path)
    if (new Set(products).size !== products.length) issue(`"${o.id}" repeats a product`, path)

    for (const pk of o.packages) {
      const product = byId.get(pk.product)
      if (!product) issue(`"${o.id}" package "${pk.key}" names unknown "${pk.product}"`, path)
      else if (product.status === 'legacy') issue(`legacy "${pk.product}" is never offered`, path)

      if (pk.key.startsWith('$rc_')) {
        const slotPeriod = PERIOD_SLOTS.get(pk.key)
        if (!slotPeriod) issue(`"${o.id}" uses unsupported slot "${pk.key}"`, path)
        else if (product && product.status !== 'legacy' && product.period !== slotPeriod) {
          issue(`"${o.id}" slot "${pk.key}" holds a ${product.period} product`, path)
        }
      }
    }

    // The paywall reads its two prices from the predefined Monthly and Annual slots.
    if (o.id === OFFERING_ID) {
      const slots = [...keys].sort().join(',')
      if (slots !== '$rc_annual,$rc_monthly') {
        issue(`"${o.id}" must hold exactly the $rc_monthly and $rc_annual slots`, path)
      }
    }
  })
}

/** The catalog's shape and every cross-field rule. */
export const storeCatalogSchema = catalogShape.superRefine((catalog, ctx) => {
  const issue: Issue = (message, path = []) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path })
  checkGroups(catalog, issue)
  checkProducts(catalog, issue)
  checkOfferings(catalog, issue)
})

/** Parse and check a catalog; throws a readable error listing every broken rule. */
export function parseStoreCatalog(input: unknown): StoreCatalog {
  const result = storeCatalogSchema.safeParse(input)
  if (result.success) return result.data
  const lines = result.error.issues.map(
    (i) => `  - ${i.path.join('.') || 'catalog'}: ${i.message}`
  )
  throw new Error(`Store catalog is invalid:\n${lines.join('\n')}`)
}
