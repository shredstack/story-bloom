import { describe, expect, it, vi } from 'vitest'
import { deleteRevenueCatCustomer } from './server'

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
