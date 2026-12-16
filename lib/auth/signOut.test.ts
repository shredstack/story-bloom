import { describe, expect, it, vi } from 'vitest'
import {
  PRE_SIGN_OUT_HOOKS,
  clearAccountScopedKeys,
  isAccountScopedKey,
  logOutPurchases,
  runSignOut,
  safeRedirectPath,
  type SignOutDeps,
} from './signOut'

function deps(overrides: Partial<SignOutDeps> = {}, calls: string[] = []): SignOutDeps {
  return {
    hooks: [],
    signOut: vi.fn(async () => {
      calls.push('signOut')
    }),
    clearClientState: vi.fn(() => {
      calls.push('clear')
    }),
    navigate: vi.fn((path: string) => {
      calls.push(`navigate:${path}`)
    }),
    ...overrides,
  }
}

describe('runSignOut', () => {
  it('runs hooks, signs out, clears state, then navigates', async () => {
    const calls: string[] = []
    await runSignOut('/account/delete?deleted=1', deps({ hooks: [{ name: 'h', run: async () => void calls.push('hook') }] }, calls))
    expect(calls).toEqual(['hook', 'signOut', 'clear', 'navigate:/account/delete?deleted=1'])
  })

  it('still signs out when a hook throws', async () => {
    const calls: string[] = []
    const warn = vi.fn()
    const d = deps(
      {
        warn,
        hooks: [
          {
            name: 'purchases',
            run: async () => {
              throw new Error('plugin exploded')
            },
          },
          { name: 'next', run: async () => void calls.push('next hook') },
        ],
      },
      calls
    )
    await runSignOut('/', d)
    expect(calls).toEqual(['next hook', 'signOut', 'clear', 'navigate:/'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('purchases'), expect.any(Error))
  })

  it('still signs out when a hook throws synchronously', async () => {
    const d = deps({
      hooks: [
        {
          name: 'sync',
          run: () => {
            throw new Error('sync throw')
          },
        },
      ],
    })
    await runSignOut('/', d)
    expect(d.signOut).toHaveBeenCalled()
  })

  it('still signs out when a hook hangs', async () => {
    const d = deps({ hookTimeoutMs: 10, hooks: [{ name: 'hang', run: () => new Promise<void>(() => {}) }] })
    await runSignOut('/', d)
    expect(d.signOut).toHaveBeenCalled()
    expect(d.navigate).toHaveBeenCalledWith('/')
  })

  it('still clears state and navigates when Supabase sign-out fails', async () => {
    const d = deps({
      signOut: async () => {
        throw new Error('offline')
      },
    })
    await runSignOut('/', d)
    expect(d.clearClientState).toHaveBeenCalled()
    expect(d.navigate).toHaveBeenCalledWith('/')
  })

  it('still clears state and navigates when Supabase sign-out resolves with an error', async () => {
    // What happens right after account deletion: the user is gone, so
    // /logout answers 401/403 and supabase-js resolves { error } instead of throwing.
    const calls: string[] = []
    const d = deps({}, calls)
    d.signOut = vi.fn(async () => {
      calls.push('signOut')
      return { error: { status: 403, message: 'User from sub claim in JWT does not exist' } }
    })
    await runSignOut('/account/delete?deleted=1', d)
    expect(calls).toEqual(['signOut', 'clear', 'navigate:/account/delete?deleted=1'])
  })

  it('never navigates off-site', async () => {
    const d = deps()
    await runSignOut('https://evil.example', d)
    expect(d.navigate).toHaveBeenCalledWith('/')
  })
})

describe('safeRedirectPath', () => {
  it('keeps same-origin paths and replaces everything else with /', () => {
    expect(safeRedirectPath('/account/delete?deleted=1')).toBe('/account/delete?deleted=1')
    expect(safeRedirectPath(undefined)).toBe('/')
    expect(safeRedirectPath('')).toBe('/')
    expect(safeRedirectPath('//evil.example')).toBe('/')
    expect(safeRedirectPath('/\\evil.example')).toBe('/')
    expect(safeRedirectPath('javascript:alert(1)')).toBe('/')
  })
})

describe('account-scoped client state', () => {
  it('knows which keys belong to the account', () => {
    expect(isAccountScopedKey('storybloom-parent-verified')).toBe(true)
    expect(isAccountScopedKey('storybloom-selected-child')).toBe(true)
    expect(isAccountScopedKey('storybloom-reading-prefs:child-1')).toBe(true)
    expect(isAccountScopedKey('storybloom-reading-pos:story-1')).toBe(true)
    expect(isAccountScopedKey('storybloom-font-size')).toBe(false)
    expect(isAccountScopedKey('storybloom-auth')).toBe(false)
  })

  it('removes only account-scoped keys from a store', () => {
    const data = new Map([
      ['storybloom-parent-verified', 'true'],
      ['storybloom-reading-prefs:c1', '{}'],
      ['storybloom-reading-pos:s1', '3'],
      ['storybloom-font-size', 'large'],
      ['other', 'x'],
    ])
    const store = {
      get length() {
        return data.size
      },
      key: (i: number) => Array.from(data.keys())[i] ?? null,
      removeItem: (k: string) => void data.delete(k),
    }
    expect(clearAccountScopedKeys(store)).toBe(3)
    expect(Array.from(data.keys())).toEqual(['storybloom-font-size', 'other'])
    expect(clearAccountScopedKeys(null)).toBe(0)
  })
})

describe('purchases hook point', () => {
  it('is registered, and is a no-op off native (no RevenueCat plugin)', async () => {
    expect(PRE_SIGN_OUT_HOOKS.map((h) => h.name)).toEqual(['purchases'])
    await expect(logOutPurchases()).resolves.toBeUndefined()
  })
})
