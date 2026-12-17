import { describe, expect, it, vi } from 'vitest'
import {
  deleteAccount,
  deleteOutcomeResponse,
  parseDeleteAccountBody,
  type DeleteAccountDeps,
} from './deleteAccount'
import { createFakeStorage } from './fakeStorage'
import { deleteAccountStorage } from './storage'

const USER = '11111111-1111-1111-1111-111111111111'

function deps(overrides: Partial<DeleteAccountDeps> = {}, calls: string[] = []): DeleteAccountDeps {
  return {
    cancelWebSubscriptions: vi.fn(async () => {
      calls.push('web')
      return { ok: true as const, status: 'none' as const }
    }),
    deleteRevenueCatCustomer: vi.fn(async () => {
      calls.push('revenuecat')
      return { ok: true as const, status: 'deleted' as const }
    }),
    deleteStorage: vi.fn(async () => {
      calls.push('storage')
      return { ok: true as const, removed: { 'word-audio': 2 } }
    }),
    deleteAuthUser: vi.fn(async () => {
      calls.push('auth')
      return { ok: true as const, status: 'deleted' as const }
    }),
    ...overrides,
  }
}

describe('parseDeleteAccountBody', () => {
  it("accepts { confirm: 'DELETE', password } and returns the password", () => {
    expect(parseDeleteAccountBody({ confirm: 'DELETE', password: 'hunter2' })).toEqual({ ok: true, password: 'hunter2' })
    expect(parseDeleteAccountBody({ confirm: 'DELETE', password: ' spaced ', extra: 1 })).toEqual({
      ok: true,
      password: ' spaced ',
    })
  })

  it('rejects a missing or wrong confirmation', () => {
    for (const body of [null, undefined, 'DELETE', [], {}, { confirm: 'delete' }, { confirm: ' DELETE' }, { confirm: true }]) {
      expect(parseDeleteAccountBody(body)).toMatchObject({ ok: false, error: 'confirmation_required' })
    }
  })

  it('requires a non-empty password string', () => {
    for (const password of [undefined, null, '', 123, ['hunter2']]) {
      expect(parseDeleteAccountBody({ confirm: 'DELETE', password })).toMatchObject({
        ok: false,
        error: 'password_required',
      })
    }
  })
})

describe('deleteAccount', () => {
  it('cancels web subscriptions, then runs RevenueCat, storage and the auth user', async () => {
    const calls: string[] = []
    const outcome = await deleteAccount(USER, deps({}, calls))
    expect(calls).toEqual(['web', 'revenuecat', 'storage', 'auth'])
    expect(outcome).toEqual({
      ok: true,
      webSubscriptionsCancelled: 0,
      revenueCat: 'deleted',
      storageRemoved: { 'word-audio': 2 },
      authUser: 'deleted',
    })
  })

  it('passes the user id to every step', async () => {
    const d = deps()
    await deleteAccount(USER, d)
    expect(d.deleteRevenueCatCustomer).toHaveBeenCalledWith(USER)
    expect(d.deleteStorage).toHaveBeenCalledWith(USER)
    expect(d.deleteAuthUser).toHaveBeenCalledWith(USER)
  })

  it('aborts on a RevenueCat failure before deleting anything', async () => {
    const calls: string[] = []
    const d = deps(
      {
        deleteRevenueCatCustomer: async () => {
          calls.push('revenuecat')
          return { ok: false, status: 'error', httpStatus: 503, message: 'RevenueCat answered 503' }
        },
      },
      calls
    )
    const outcome = await deleteAccount(USER, d)
    expect(calls).toEqual(['web', 'revenuecat'])
    expect(d.deleteStorage).not.toHaveBeenCalled()
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
    expect(outcome).toEqual({ ok: false, step: 'revenuecat', retryable: true, detail: 'http 503' })
  })

  it('aborts when the RevenueCat step throws', async () => {
    const d = deps({
      deleteRevenueCatCustomer: async () => {
        throw new Error('boom')
      },
    })
    expect(await deleteAccount(USER, d)).toMatchObject({ ok: false, step: 'revenuecat' })
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('carries on when RevenueCat is not configured or never saw the user', async () => {
    for (const status of ['skipped', 'not_found'] as const) {
      const outcome = await deleteAccount(
        USER,
        deps({ deleteRevenueCatCustomer: async () => ({ ok: true, status }) })
      )
      expect(outcome).toMatchObject({ ok: true, revenueCat: status })
    }
  })

  it('aborts on a storage failure and keeps the auth user', async () => {
    const d = deps({
      deleteStorage: async () => ({ ok: false, bucket: 'word-audio', message: 'remove failed', removed: {} }),
    })
    const outcome = await deleteAccount(USER, d)
    expect(outcome).toEqual({ ok: false, step: 'storage', retryable: true, detail: 'word-audio: remove failed' })
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('aborts when the storage step throws', async () => {
    const d = deps({
      deleteStorage: async () => {
        throw new Error('timeout')
      },
    })
    expect(await deleteAccount(USER, d)).toMatchObject({ ok: false, step: 'storage', detail: 'timeout' })
    expect(d.deleteAuthUser).not.toHaveBeenCalled()
  })

  it('reports an auth failure as retryable', async () => {
    const outcome = await deleteAccount(USER, deps({ deleteAuthUser: async () => ({ ok: false, message: 'db error' }) }))
    expect(outcome).toEqual({ ok: false, step: 'auth', retryable: true, detail: 'db error' })
  })

  it('treats an auth user that is already gone as deleted', async () => {
    const outcome = await deleteAccount(USER, deps({ deleteAuthUser: async () => ({ ok: true, status: 'not_found' }) }))
    expect(outcome).toMatchObject({ ok: true, authUser: 'not_found' })
  })

  it('completes on retry after a partial storage failure, with the real storage step', async () => {
    const storage = createFakeStorage({
      'user-profile-images': [`${USER}/p.jpg`],
      'word-audio': [`${USER}/c/w/a.webm`],
      'scavenger-hunt-prompt-images': ['prompts/p1.png'],
    })
    storage.failRemoveOnce.add('word-audio')
    const lookups = {
      petIds: async () => [],
      storyIllustrationUrls: async () => [],
      urlsReferencedOutsideAccount: async () => new Set<string>(),
    }
    let authDeleted = 0
    let rcCalls = 0
    const d: DeleteAccountDeps = {
      cancelWebSubscriptions: async () => ({ ok: true, status: 'none' }),
      // The first call deletes; the retry gets RevenueCat's 404.
      deleteRevenueCatCustomer: async () => ({ ok: true, status: rcCalls++ === 0 ? 'deleted' : 'not_found' }),
      deleteStorage: (userId) => deleteAccountStorage(userId, storage, lookups),
      deleteAuthUser: async () => {
        authDeleted++
        return { ok: true, status: 'deleted' }
      },
    }

    const first = await deleteAccount(USER, d)
    expect(first).toMatchObject({ ok: false, step: 'storage' })
    expect(authDeleted).toBe(0)
    expect(storage.paths('user-profile-images')).toEqual([])
    expect(storage.paths('word-audio')).toEqual([`${USER}/c/w/a.webm`])

    const second = await deleteAccount(USER, d)
    expect(second).toMatchObject({ ok: true, revenueCat: 'not_found' })
    expect(authDeleted).toBe(1)
    expect(storage.paths('word-audio')).toEqual([])
    expect(storage.paths('scavenger-hunt-prompt-images')).toEqual(['prompts/p1.png'])
  })

  it('logs ids and counts only', async () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = []
    await deleteAccount(USER, deps({ log: (event, fields) => lines.push({ event, fields }) }))
    expect(lines.map((l) => l.event)).toEqual([
      'account_delete_started',
      'account_delete_web_subscriptions',
      'account_delete_revenuecat',
      'account_delete_storage',
      'account_delete_finished',
    ])
    for (const { fields } of lines) {
      expect(Object.keys(fields).every((k) => ['userId', 'status', 'removed', 'authUser', 'cancelled', 'ms', 'totalMs'].includes(k))).toBe(
        true
      )
    }
  })

  it('logs how long each step took, and the total', async () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = []
    let clock = 1000
    const tick = (ms: number) => async <T>(value: T) => {
      clock += ms
      return value
    }
    await deleteAccount(
      USER,
      deps({
        now: () => clock,
        log: (event, fields) => lines.push({ event, fields }),
        deleteRevenueCatCustomer: vi.fn(() => tick(200)({ ok: true as const, status: 'deleted' as const })),
        deleteStorage: vi.fn(() => tick(5000)({ ok: true as const, removed: {} })),
        deleteAuthUser: vi.fn(() => tick(300)({ ok: true as const, status: 'deleted' as const })),
      })
    )
    const byEvent = Object.fromEntries(lines.map((l) => [l.event, l.fields]))
    expect(byEvent.account_delete_revenuecat).toMatchObject({ ms: 200 })
    expect(byEvent.account_delete_storage).toMatchObject({ ms: 5000 })
    expect(byEvent.account_delete_finished).toMatchObject({ ms: 300, totalMs: 5500 })
  })

  it('logs the failing step’s duration', async () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = []
    let clock = 0
    await deleteAccount(
      USER,
      deps({
        now: () => clock,
        log: (event, fields) => lines.push({ event, fields }),
        deleteStorage: vi.fn(async () => {
          clock += 61_000
          throw new Error('timeout')
        }),
      })
    )
    expect(lines.at(-1)).toMatchObject({
      event: 'account_delete_failed',
      fields: { step: 'storage', ms: 61_000, totalMs: 61_000 },
    })
  })
})

describe('deleteAccount: web subscriptions (Phase 6)', () => {
  it('cancels web subscriptions first, and reports how many', async () => {
    const calls: string[] = []
    const outcome = await deleteAccount(
      USER,
      deps(
        {
          cancelWebSubscriptions: vi.fn(async () => {
            calls.push('web')
            return { ok: true as const, status: 'cancelled' as const, cancelled: 1 }
          }),
        },
        calls
      )
    )
    expect(calls[0]).toBe('web')
    expect(outcome).toMatchObject({ ok: true, webSubscriptionsCancelled: 1 })
  })

  it('deletes nothing when a web subscription could not be cancelled', async () => {
    const calls: string[] = []
    for (const cancel of [
      async () => ({ ok: false as const, reason: 'error' as const, httpStatus: 503, message: 'down' }),
      async () => ({ ok: false as const, reason: 'not_configured' as const, message: 'no key' }),
      async () => {
        throw new Error('boom')
      },
    ]) {
      const outcome = await deleteAccount(USER, deps({ cancelWebSubscriptions: vi.fn(cancel) }, calls))
      expect(outcome).toMatchObject({ ok: false, step: 'web_subscription' })
      const { status, body } = deleteOutcomeResponse(outcome)
      expect(status).toBe(502)
      expect(body.error).toBe('web_subscription_cancel_failed')
      expect(String(body.message)).toMatch(/nothing was deleted/)
    }
    expect(calls).toEqual([])
  })
})

describe('deleteOutcomeResponse', () => {
  it('answers 200 with the store-subscription reminder on success', () => {
    const { status, body } = deleteOutcomeResponse({
      ok: true,
      webSubscriptionsCancelled: 0,
      revenueCat: 'skipped',
      storageRemoved: {},
      authUser: 'deleted',
    })
    expect(status).toBe(200)
    expect(body.deleted).toBe(true)
    expect(String(body.storeSubscriptionNote)).toMatch(/does not cancel/)
  })

  it('answers 502 for RevenueCat and 500 for later steps, all retryable', () => {
    expect(deleteOutcomeResponse({ ok: false, step: 'revenuecat', retryable: true, detail: '' })).toMatchObject({
      status: 502,
      body: { deleted: false, error: 'billing_provider_unavailable', retryable: true },
    })
    expect(deleteOutcomeResponse({ ok: false, step: 'storage', retryable: true, detail: '' })).toMatchObject({
      status: 500,
      body: { error: 'storage_delete_failed', retryable: true },
    })
    expect(deleteOutcomeResponse({ ok: false, step: 'auth', retryable: true, detail: '' })).toMatchObject({
      status: 500,
      body: { error: 'account_delete_failed', retryable: true },
    })
  })
})
