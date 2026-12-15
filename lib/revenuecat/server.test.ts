import { describe, expect, it, vi } from 'vitest'
import {
  deleteRevenueCatCustomer,
  entitlementStatesFrom,
  fetchSubscriberSnapshot,
  parseSubscriberResponse,
} from './server'

function fakeFetch(status: number) {
  return vi.fn(async () => new Response(status === 204 ? null : '{}', { status }))
}

describe('deleteRevenueCatCustomer', () => {
  it('is a no-op without a secret key, and makes no request', async () => {
    const fetch = fakeFetch(200)
    expect(await deleteRevenueCatCustomer('user-1', { secretKey: null, fetch })).toEqual({ ok: true, status: 'skipped' })
    expect(await deleteRevenueCatCustomer('user-1', { secretKey: '  ', fetch })).toEqual({ ok: true, status: 'skipped' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('reads REVENUECAT_SECRET_KEY when no key is injected', async () => {
    const fetch = fakeFetch(200)
    const previous = process.env.REVENUECAT_SECRET_KEY
    delete process.env.REVENUECAT_SECRET_KEY
    try {
      expect(await deleteRevenueCatCustomer('user-1', { fetch })).toEqual({ ok: true, status: 'skipped' })
      process.env.REVENUECAT_SECRET_KEY = 'sk_env'
      expect(await deleteRevenueCatCustomer('user-1', { fetch })).toEqual({ ok: true, status: 'deleted' })
    } finally {
      if (previous === undefined) delete process.env.REVENUECAT_SECRET_KEY
      else process.env.REVENUECAT_SECRET_KEY = previous
    }
  })

  it('sends DELETE /v1/subscribers/{id} with the bearer key', async () => {
    const fetch = fakeFetch(200)
    const result = await deleteRevenueCatCustomer('user/1', { secretKey: 'sk_test', fetch })
    expect(result).toEqual({ ok: true, status: 'deleted' })
    expect(fetch).toHaveBeenCalledWith('https://api.revenuecat.com/v1/subscribers/user%2F1', {
      method: 'DELETE',
      headers: { Authorization: 'Bearer sk_test', 'Content-Type': 'application/json' },
    })
  })

  it('counts 404 (customer never existed) as success', async () => {
    expect(await deleteRevenueCatCustomer('user-1', { secretKey: 'sk', fetch: fakeFetch(404) })).toEqual({
      ok: true,
      status: 'not_found',
    })
  })

  it('treats 5xx, 401 and 429 as retryable errors', async () => {
    for (const status of [500, 503, 401, 429]) {
      const result = await deleteRevenueCatCustomer('user-1', { secretKey: 'sk', fetch: fakeFetch(status) })
      expect(result).toMatchObject({ ok: false, status: 'error', httpStatus: status })
    }
  })

  it('treats a network failure as an error and never throws', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    expect(await deleteRevenueCatCustomer('user-1', { secretKey: 'sk', fetch })).toEqual({
      ok: false,
      status: 'error',
      message: 'fetch failed',
    })
  })
})

// ---------------------------------------------------------------------------
// Subscriber snapshot → entitlement state (port of Kivi's subscriber.test.ts)

const SNAP_NOW = new Date('2026-12-16T12:00:00Z')

function snapshot(entitlement: Record<string, unknown> = {}, subscription: Record<string, unknown> = {}) {
  return {
    request_date: '2026-12-16T12:00:00Z',
    subscriber: {
      original_app_user_id: '00000000-0000-4000-8000-000000000001',
      subscriber_attributes: { $email: { value: 'never-stored@example.test' } },
      entitlements: {
        storybloom_premium: {
          product_identifier: 'storybloom_premium_monthly',
          purchase_date: '2026-12-01T00:00:00Z',
          expires_date: '2027-01-01T00:00:00Z',
          grace_period_expires_date: null,
          ...entitlement,
        },
      },
      subscriptions: {
        storybloom_premium_monthly: {
          store: 'app_store',
          is_sandbox: true,
          unsubscribe_detected_at: null,
          billing_issues_detected_at: null,
          refunded_at: null,
          ...subscription,
        },
      },
    },
  }
}

function stateOf(json: unknown) {
  const sub = parseSubscriberResponse(json)
  expect(sub).not.toBeNull()
  const [state] = entitlementStatesFrom(sub!, SNAP_NOW)
  return state
}

describe('entitlementStatesFrom', () => {
  it('writes the CURRENT product, whatever product an event named', () => {
    expect(stateOf(snapshot({ product_identifier: 'storybloom_premium_annual' }, {}))).toMatchObject({
      entitlementId: 'storybloom_premium',
      productId: 'storybloom_premium_annual',
    })
  })

  it('an active renewing subscription', () => {
    expect(stateOf(snapshot())).toMatchObject({
      status: 'active',
      store: 'app_store',
      periodStart: '2026-12-01T00:00:00Z',
      periodEnd: '2027-01-01T00:00:00Z',
      willRenew: true,
    })
  })

  it('CANCELLATION: stays active until expiry, and will not renew', () => {
    const state = stateOf(snapshot({}, { unsubscribe_detected_at: '2026-12-10T00:00:00Z' }))
    expect(state).toMatchObject({ status: 'active', periodEnd: '2027-01-01T00:00:00Z', willRenew: false })
  })

  it('CANCELLATION: expired once the paid period has passed', () => {
    const state = stateOf(
      snapshot({ expires_date: '2026-12-15T00:00:00Z' }, { unsubscribe_detected_at: '2026-12-10T00:00:00Z' })
    )
    expect(state).toMatchObject({ status: 'expired', willRenew: false })
  })

  it('keeps access through a grace period, ending with it', () => {
    const state = stateOf(
      snapshot({ expires_date: '2026-12-10T00:00:00Z', grace_period_expires_date: '2026-12-20T00:00:00Z' })
    )
    expect(state).toMatchObject({ status: 'in_grace_period', periodEnd: '2026-12-20T00:00:00Z' })
  })

  it('marks a billing issue inside the paid period as grace', () => {
    expect(stateOf(snapshot({}, { billing_issues_detected_at: '2026-12-15T00:00:00Z' })).status).toBe('in_grace_period')
  })

  it('a refund ends it', () => {
    expect(stateOf(snapshot({ expires_date: '2026-12-12T00:00:00Z' }, { refunded_at: '2026-12-12T00:00:00Z' }))).toMatchObject({
      status: 'expired',
      willRenew: false,
    })
  })

  it('treats a non-expiring entitlement as active, renewal unknown', () => {
    expect(stateOf(snapshot({ expires_date: null }))).toMatchObject({ status: 'active', periodEnd: null, willRenew: null })
  })

  it('finds a Play subscription keyed product:basePlan', () => {
    const json = snapshot({ product_plan_identifier: 'monthly' })
    const subs = json.subscriber.subscriptions as Record<string, unknown>
    subs['storybloom_premium_monthly:monthly'] = { ...(subs.storybloom_premium_monthly as object), store: 'play_store' }
    delete subs.storybloom_premium_monthly
    expect(stateOf(json)).toMatchObject({ store: 'play_store', willRenew: true })
  })

  it('keeps only the entitlement and its subscription, never subscriber attributes', () => {
    const state = stateOf(snapshot())
    expect(JSON.stringify(state.raw)).not.toContain('never-stored')
    expect(state.raw.source).toBe('snapshot')
  })
})

describe('parseSubscriberResponse', () => {
  it('rejects payloads that are not a subscriber', () => {
    expect(parseSubscriberResponse(null)).toBeNull()
    expect(parseSubscriberResponse({})).toBeNull()
    expect(parseSubscriberResponse({ subscriber: { entitlements: { x: { expires_date: null } } } })).toBeNull()
  })
  it('accepts a customer with no entitlements', () => {
    expect(parseSubscriberResponse({ subscriber: { entitlements: {} } })).toEqual({ entitlements: {}, subscriptions: {} })
  })
})

describe('fetchSubscriberSnapshot', () => {
  const ID = '00000000-0000-4000-8000-000000000001'

  it('reports not_configured without a key, and never fetches', async () => {
    const f = vi.fn()
    expect(await fetchSubscriberSnapshot(ID, { secretKey: '', fetch: f })).toEqual({ ok: false, status: 'not_configured' })
    expect(f).not.toHaveBeenCalled()
  })

  it('GETs the subscriber with the secret key and parses it', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(snapshot()), { status: 200 }))
    const result = await fetchSubscriberSnapshot(ID, { secretKey: ' sk_test ', fetch: f as unknown as typeof fetch })
    expect(result.ok).toBe(true)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`https://api.revenuecat.com/v1/subscribers/${ID}`)
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk_test')
  })

  it('reports retryable errors for non-2xx, bad payloads and network failures', async () => {
    const r500 = await fetchSubscriberSnapshot(ID, {
      secretKey: 'sk',
      fetch: (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
    })
    expect(r500).toMatchObject({ ok: false, status: 'error', httpStatus: 500 })
    const bad = await fetchSubscriberSnapshot(ID, {
      secretKey: 'sk',
      fetch: (async () => new Response('{"nope":1}', { status: 200 })) as unknown as typeof fetch,
    })
    expect(bad).toMatchObject({ ok: false, status: 'error' })
    const down = await fetchSubscriberSnapshot(ID, {
      secretKey: 'sk',
      fetch: (async () => {
        throw new Error('ECONNRESET')
      }) as unknown as typeof fetch,
    })
    expect(down).toMatchObject({ ok: false, status: 'error', message: 'ECONNRESET' })
  })
})
