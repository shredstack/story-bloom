import { describe, expect, it, vi } from 'vitest'
import { cancelWebSubscriptions, needsCancel, parseSubscription } from './webSubscriptions'

const USER = '11111111-1111-1111-1111-111111111111'
const LIST = `https://api.revenuecat.com/v2/projects/proj1/customers/${USER}/subscriptions?limit=100`

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const web = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  store: 'rc_billing',
  status: 'active',
  auto_renewal_status: 'will_renew',
  ...over,
})

/** A fake RevenueCat: answers by method + URL, records every call. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = []
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url)}`
    calls.push(key)
    const route = routes[key]
    if (!route) throw new Error(`unexpected ${key}`)
    return route()
  })
  return { fetch: fn as unknown as typeof fetch, calls }
}

const configured = { apiKey: 'sk_test', projectId: 'proj1', hasRenewingWebSubscription: async () => false }

describe('needsCancel', () => {
  it('cancels only a web subscription that will renew', () => {
    const s = (over: Record<string, unknown>) => parseSubscription(web('s', over))!
    expect(needsCancel(s({}))).toBe(true)
    expect(needsCancel(s({ status: 'trialing' }))).toBe(true)
    expect(needsCancel(s({ status: 'in_billing_retry' }))).toBe(true)
    expect(needsCancel(s({ auto_renewal_status: 'will_not_renew' }))).toBe(false)
    expect(needsCancel(s({ status: 'expired' }))).toBe(false)
    // The App Store and Play are the seller there; the parent cancels in the store.
    expect(needsCancel(s({ store: 'app_store' }))).toBe(false)
    expect(needsCancel(s({ store: 'RC_BILLING' }))).toBe(true)
  })

  it('ignores items without an id', () => {
    expect(parseSubscription({ store: 'rc_billing' })).toBeNull()
    expect(parseSubscription(null)).toBeNull()
  })
})

describe('cancelWebSubscriptions with the API key', () => {
  it('cancels every renewing web subscription, and nothing else', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${LIST}`]: () =>
        json(200, {
          items: [
            web('sub_web'),
            web('sub_done', { auto_renewal_status: 'will_not_renew' }),
            web('sub_ios', { store: 'app_store' }),
          ],
          next_page: null,
        }),
      'POST https://api.revenuecat.com/v2/projects/proj1/subscriptions/sub_web/actions/cancel': () => json(200, {}),
    })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch })).toEqual({
      ok: true,
      status: 'cancelled',
      cancelled: 1,
    })
    expect(calls).toHaveLength(2)
  })

  it('reads every page', async () => {
    const { fetch } = fakeFetch({
      [`GET ${LIST}`]: () => json(200, { items: [], next_page: `/v2/projects/proj1/customers/${USER}/subscriptions?starting_after=x` }),
      [`GET https://api.revenuecat.com/v2/projects/proj1/customers/${USER}/subscriptions?starting_after=x`]: () =>
        json(200, { items: [web('sub_2')] }),
      'POST https://api.revenuecat.com/v2/projects/proj1/subscriptions/sub_2/actions/cancel': () => json(200, {}),
    })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch })).toMatchObject({ status: 'cancelled', cancelled: 1 })
  })

  it('treats an unknown customer as nothing to cancel', async () => {
    const { fetch } = fakeFetch({ [`GET ${LIST}`]: () => json(404, {}) })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch })).toEqual({ ok: true, status: 'none' })
  })

  it('accepts a refused cancel when the subscription no longer renews', async () => {
    const sub = 'https://api.revenuecat.com/v2/projects/proj1/subscriptions/sub_web'
    const { fetch } = fakeFetch({
      [`GET ${LIST}`]: () => json(200, { items: [web('sub_web')] }),
      [`POST ${sub}/actions/cancel`]: () => json(409, {}),
      [`GET ${sub}`]: () => json(200, web('sub_web', { auto_renewal_status: 'will_not_renew' })),
    })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch })).toMatchObject({ ok: true })
  })

  it('fails (so nothing is deleted) when a subscription would still renew', async () => {
    const sub = 'https://api.revenuecat.com/v2/projects/proj1/subscriptions/sub_web'
    const { fetch } = fakeFetch({
      [`GET ${LIST}`]: () => json(200, { items: [web('sub_web')] }),
      [`POST ${sub}/actions/cancel`]: () => json(503, {}),
      [`GET ${sub}`]: () => json(200, web('sub_web')),
    })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch })).toMatchObject({
      ok: false,
      reason: 'error',
      httpStatus: 503,
    })
  })

  it('fails on a listing error or a network error', async () => {
    const listError = fakeFetch({ [`GET ${LIST}`]: () => json(500, {}) })
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch: listError.fetch })).toMatchObject({
      ok: false,
      httpStatus: 500,
    })
    const offline = vi.fn(async () => {
      throw new Error('ECONNRESET')
    }) as unknown as typeof fetch
    expect(await cancelWebSubscriptions(USER, { ...configured, fetch: offline })).toMatchObject({
      ok: false,
      message: 'ECONNRESET',
    })
  })
})

describe('cancelWebSubscriptions without the API key', () => {
  const unconfigured = { apiKey: null, projectId: null }

  it("deletes as before when the account has no web subscription that might renew", async () => {
    const neverCalled = vi.fn()
    const result = await cancelWebSubscriptions(USER, {
      ...unconfigured,
      fetch: neverCalled as unknown as typeof fetch,
      hasRenewingWebSubscription: async () => false,
    })
    expect(result).toEqual({ ok: true, status: 'none' })
    expect(neverCalled).not.toHaveBeenCalled()
  })

  it('refuses when one might renew, so it is never charged after deletion', async () => {
    expect(
      await cancelWebSubscriptions(USER, { ...unconfigured, hasRenewingWebSubscription: async () => true })
    ).toMatchObject({ ok: false, reason: 'not_configured' })
  })

  it('refuses when the lookup fails', async () => {
    expect(
      await cancelWebSubscriptions(USER, {
        ...unconfigured,
        hasRenewingWebSubscription: async () => {
          throw new Error('db down')
        },
      })
    ).toMatchObject({ ok: false, reason: 'error' })
  })
})
