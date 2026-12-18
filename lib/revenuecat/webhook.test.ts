import { describe, expect, it, vi } from 'vitest'
import type { SubscriberSnapshotResult } from './server'
import {
  bearerSecretMatches,
  handleRevenueCatWebhook,
  parseWebhookBody,
  statesFromEvent,
  type SubscriptionUpsertRow,
  type WebhookDeps,
} from './webhook'

const SECRET = 's3cret'
const USER = '6f1c2a54-9d3e-4b7a-8c11-0e2f3a4b5c6d'
const OTHER = '7a2d3b65-0e4f-4c8b-9d22-1f3a4b5c6d7e'
const NOW = new Date('2026-12-16T12:00:00Z')
const FUTURE_MS = Date.parse('2027-01-01T00:00:00Z')
const PAST_MS = Date.parse('2026-12-10T00:00:00Z')

const event = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    api_version: '1.0',
    event: {
      id: 'evt-1',
      type: 'INITIAL_PURCHASE',
      environment: 'SANDBOX',
      app_user_id: USER,
      entitlement_ids: ['storybloom_premium'],
      product_id: 'storybloom_premium_monthly',
      store: 'APP_STORE',
      purchased_at_ms: Date.parse('2026-12-01T00:00:00Z'),
      expiration_at_ms: FUTURE_MS,
      brand_new_field: 1,
      ...over,
    },
  })

const snapshotOk = (over: Record<string, unknown> = {}, sub: Record<string, unknown> = {}): SubscriberSnapshotResult => ({
  ok: true,
  subscriber: {
    entitlements: {
      storybloom_premium: {
        product_identifier: 'storybloom_premium_annual',
        purchase_date: '2026-12-01T00:00:00Z',
        expires_date: '2027-12-01T00:00:00Z',
        grace_period_expires_date: null,
        ...over,
      },
    },
    subscriptions: { storybloom_premium_annual: { store: 'app_store', is_sandbox: true, ...sub } },
  },
})

function deps(over: Partial<WebhookDeps> = {}) {
  const upserts: SubscriptionUpsertRow[][] = []
  const d: WebhookDeps & { upserts: SubscriptionUpsertRow[][] } = {
    secret: SECRET,
    userExists: vi.fn(async () => true),
    fetchSnapshot: vi.fn(async () => snapshotOk()),
    upsert: vi.fn(async (rows: SubscriptionUpsertRow[]) => {
      upserts.push(rows)
    }),
    now: () => NOW,
    log: vi.fn(),
    upserts,
    ...over,
  }
  return d
}

describe('bearerSecretMatches', () => {
  it('matches only the exact bearer header', () => {
    expect(bearerSecretMatches(`Bearer ${SECRET}`, SECRET)).toBe(true)
    expect(bearerSecretMatches('Bearer nope', SECRET)).toBe(false)
    expect(bearerSecretMatches(SECRET, SECRET)).toBe(false)
    expect(bearerSecretMatches(null, SECRET)).toBe(false)
  })
  it('fails closed when the secret is unset or blank', () => {
    expect(bearerSecretMatches('Bearer ', '')).toBe(false)
    expect(bearerSecretMatches('Bearer undefined', undefined)).toBe(false)
    expect(bearerSecretMatches('Bearer  ', '  ')).toBe(false)
  })
})

describe('POST /api/revenuecat/webhook: auth', () => {
  it.each([
    ['no header', null],
    ['wrong secret', 'Bearer nope'],
    ['wrong secret of a different length', 'Bearer s3cret-and-more'],
    ['secret without the Bearer prefix', SECRET],
  ])('rejects %s with 403 and touches nothing', async (_label, auth) => {
    const d = deps()
    const res = await handleRevenueCatWebhook(auth, event(), d)
    expect(res.status).toBe(403)
    expect(d.userExists).not.toHaveBeenCalled()
    expect(d.fetchSnapshot).not.toHaveBeenCalled()
    expect(d.upsert).not.toHaveBeenCalled()
  })

  it('rejects everything with 403 while REVENUECAT_WEBHOOK_SECRET is unset', async () => {
    expect((await handleRevenueCatWebhook('Bearer ', event(), deps({ secret: undefined }))).status).toBe(403)
    expect((await handleRevenueCatWebhook('Bearer undefined', event(), deps({ secret: undefined }))).status).toBe(403)
  })

  it('answers 400 to a malformed body once authenticated (the store:secrets probe)', async () => {
    const d = deps()
    expect((await handleRevenueCatWebhook(`Bearer ${SECRET}`, '{nope', d)).status).toBe(400)
    expect((await handleRevenueCatWebhook(`Bearer ${SECRET}`, JSON.stringify({ event: 'store-secrets-probe' }), d)).status).toBe(400)
    expect(d.upsert).not.toHaveBeenCalled()
  })
})

describe('POST /api/revenuecat/webhook: events that must not retry forever', () => {
  it('ignores a non-UUID app_user_id with 200 (anonymous ids, TEST events)', async () => {
    const d = deps()
    const res = await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'TEST', app_user_id: '$RCAnonymousID:abc' }), d)
    expect(res).toEqual({ status: 200, body: { ok: true, ignored: 'no_supabase_user' } })
    expect(d.fetchSnapshot).not.toHaveBeenCalled()
  })

  it('ignores an unknown user with 200 and never calls RevenueCat (it would re-create a deleted customer)', async () => {
    const d = deps({ userExists: vi.fn(async () => false) })
    const res = await handleRevenueCatWebhook(`Bearer ${SECRET}`, event(), d)
    expect(res.status).toBe(200)
    expect(res.body.users).toEqual({ [USER]: 'unknown_user' })
    expect(d.fetchSnapshot).not.toHaveBeenCalled()
    expect(d.upsert).not.toHaveBeenCalled()
  })
})

describe('POST /api/revenuecat/webhook: sync from the snapshot', () => {
  it('upserts the CURRENT product from the snapshot, not the event’s', async () => {
    const d = deps()
    const res = await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'PRODUCT_CHANGE' }), d)
    expect(res.status).toBe(200)
    expect(d.upserts).toHaveLength(1)
    expect(d.upserts[0]).toEqual([
      {
        user_id: USER,
        entitlement_id: 'storybloom_premium',
        product_id: 'storybloom_premium_annual',
        store: 'app_store',
        status: 'active',
        period_start: '2026-12-01T00:00:00Z',
        period_end: '2027-12-01T00:00:00Z',
        will_renew: true,
        rc_user_id: USER,
        raw_snapshot: expect.objectContaining({
          source: 'snapshot',
          event: { id: 'evt-1', type: 'PRODUCT_CHANGE', environment: 'SANDBOX' },
        }),
        updated_at: NOW.toISOString(),
      },
    ])
  })

  it('CANCELLATION: the row stays active until expiry, with will_renew false', async () => {
    const d = deps({
      fetchSnapshot: vi.fn(async () => snapshotOk({}, { unsubscribe_detected_at: '2026-12-15T00:00:00Z' })),
    })
    await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'CANCELLATION' }), d)
    expect(d.upserts[0][0]).toMatchObject({ status: 'active', period_end: '2027-12-01T00:00:00Z', will_renew: false })
  })

  it('EXPIRATION: expired from the snapshot', async () => {
    const d = deps({ fetchSnapshot: vi.fn(async () => snapshotOk({ expires_date: '2026-12-15T00:00:00Z' })) })
    await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'EXPIRATION', expiration_at_ms: PAST_MS }), d)
    expect(d.upserts[0][0]).toMatchObject({ status: 'expired', will_renew: false })
  })

  it('an entitlement the event names but the snapshot dropped is written expired', async () => {
    const d = deps({ fetchSnapshot: vi.fn(async (): Promise<SubscriberSnapshotResult> => ({ ok: true, subscriber: { entitlements: {}, subscriptions: {} } })) })
    await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'REFUND' }), d)
    expect(d.upserts[0]).toEqual([expect.objectContaining({ entitlement_id: 'storybloom_premium', status: 'expired' })])
  })

  it('a TRANSFER syncs both customers', async () => {
    const d = deps()
    await handleRevenueCatWebhook(
      `Bearer ${SECRET}`,
      event({ type: 'TRANSFER', app_user_id: undefined, transferred_from: [OTHER], transferred_to: [USER] }),
      d
    )
    expect(d.fetchSnapshot).toHaveBeenCalledTimes(2)
    expect(d.upserts.map((rows) => rows[0].user_id).sort()).toEqual([USER, OTHER].sort())
  })
})

describe('POST /api/revenuecat/webhook: failures answer 5xx so RevenueCat retries', () => {
  it('a failed snapshot fetch → 502, nothing written', async () => {
    const d = deps({ fetchSnapshot: vi.fn(async (): Promise<SubscriberSnapshotResult> => ({ ok: false, status: 'error', httpStatus: 500, message: 'x' })) })
    expect((await handleRevenueCatWebhook(`Bearer ${SECRET}`, event(), d)).status).toBe(502)
    expect(d.upsert).not.toHaveBeenCalled()
  })
  it('a failed upsert → 500', async () => {
    const d = deps({ upsert: vi.fn(async () => Promise.reject(new Error('db down'))) })
    expect((await handleRevenueCatWebhook(`Bearer ${SECRET}`, event(), d)).status).toBe(500)
  })
  it('a failed user lookup → 500', async () => {
    const d = deps({ userExists: vi.fn(async () => Promise.reject(new Error('auth down'))) })
    expect((await handleRevenueCatWebhook(`Bearer ${SECRET}`, event(), d)).status).toBe(500)
  })
})

describe('without REVENUECAT_SECRET_KEY: the event alone', () => {
  const noKey = () => deps({ fetchSnapshot: vi.fn(async (): Promise<SubscriberSnapshotResult> => ({ ok: false, status: 'not_configured' })) })

  it('CANCELLATION is NOT an expiry (Kivi’s bug): active until expiration_at', async () => {
    const d = noKey()
    await handleRevenueCatWebhook(`Bearer ${SECRET}`, event({ type: 'CANCELLATION' }), d)
    expect(d.upserts[0][0]).toMatchObject({
      status: 'active',
      period_end: new Date(FUTURE_MS).toISOString(),
      will_renew: false,
      raw_snapshot: expect.objectContaining({ source: 'event' }),
    })
  })

  it('maps the other event types', () => {
    const parsed = (over: Record<string, unknown>) => parseWebhookBody(JSON.parse(event(over)))!
    expect(statesFromEvent(parsed({ type: 'EXPIRATION' }), NOW)[0].status).toBe('expired')
    expect(statesFromEvent(parsed({ type: 'BILLING_ISSUE' }), NOW)[0].status).toBe('in_grace_period')
    expect(statesFromEvent(parsed({ type: 'RENEWAL' }), NOW)[0]).toMatchObject({ status: 'active', willRenew: true })
    expect(statesFromEvent(parsed({ type: 'CANCELLATION', expiration_at_ms: PAST_MS }), NOW)[0].status).toBe('expired')
  })
})

describe('parseWebhookBody', () => {
  it('keeps UUID ids only, lower-cased and deduplicated', () => {
    const parsed = parseWebhookBody({
      event: { type: 'TRANSFER', transferred_from: [USER.toUpperCase(), 'anon'], transferred_to: [USER] },
    })
    expect(parsed?.userIds).toEqual([USER])
    expect(parsed?.nonUuidIds).toBe(1)
  })
  it('accepts the single entitlement_id form', () => {
    expect(parseWebhookBody({ event: { entitlement_id: 'storybloom_premium' } })?.entitlementIds).toEqual(['storybloom_premium'])
  })

  it('spells the store as subscriber snapshots do (rc_billing, app_store)', () => {
    expect(parseWebhookBody({ event: { store: 'RC_BILLING' } })?.store).toBe('rc_billing')
    expect(parseWebhookBody({ event: { store: 'APP_STORE' } })?.store).toBe('app_store')
    expect(parseWebhookBody({ event: {} })?.store).toBeNull()
  })
})
