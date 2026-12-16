import { afterEach, describe, expect, it, vi } from 'vitest'
import { billingFetch } from './billingFetch'
import { onPaywallRequest, type PaywallRequest } from './paywallEvents'

function respond(status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })))
}

function listen() {
  const seen: PaywallRequest[] = []
  const stop = onPaywallRequest((r) => seen.push(r))
  return { seen, stop }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('billingFetch', () => {
  it('opens the paywall on a 402 and still hands back a readable response', async () => {
    respond(402, { error: 'subscription_required', reason: 'free_limit_reached', message: 'hi' })
    const { seen, stop } = listen()
    const res = await billingFetch('/api/x')
    stop()
    expect(seen).toEqual([{ surface: 'server', reason: 'free_limit_reached' }])
    expect(res.status).toBe(402)
    await expect(res.json()).resolves.toMatchObject({ message: 'hi' })
  })

  it('still opens it for a 402 that is not JSON', async () => {
    respond(402, 'Payment Required')
    const { seen, stop } = listen()
    await billingFetch('/api/x')
    stop()
    expect(seen).toEqual([{ surface: 'server', reason: 'free_stories_used' }])
  })

  it('stays quiet for everything else', async () => {
    const { seen, stop } = listen()
    for (const status of [200, 401, 403, 409, 500]) {
      respond(status, { error: 'subscription_required', reason: 'daily_cap' })
      await billingFetch('/api/x')
    }
    stop()
    expect(seen).toEqual([])
  })

  it('drops a request when nobody listens (signed out)', async () => {
    respond(402, { error: 'subscription_required', reason: 'daily_cap' })
    await expect(billingFetch('/api/x')).resolves.toBeInstanceOf(Response)
  })
})
