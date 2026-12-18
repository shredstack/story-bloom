/**
 * The one way to sign out. Every call site uses signOutEverywhere(); nothing
 * else calls supabase.auth.signOut() directly.
 *
 * Order:
 * 1. Pre-sign-out hooks, while the session still exists. Today that's only
 *    logOutPurchases(), which drops the RevenueCat identity in the native app.
 *    A hook that fails or hangs is logged and skipped: it never blocks
 *    signing out.
 * 2. Revoke the Supabase session. A network failure is swallowed: the local
 *    session is cleared either way, and the middleware gates the app.
 * 3. Clear this device's per-account client state (the parent-PIN "verified"
 *    flag, the selected child, per-child and per-story reading state). There
 *    is no React Query or other query cache in the app; the hard navigation
 *    below drops all in-memory state.
 * 4. Hard-navigate, so nothing from the old session survives in memory.
 */

import { createClient } from '@/lib/supabase/client'

/** How long one hook may take before sign-out goes ahead without it. */
export const HOOK_TIMEOUT_MS = 3000

/** sessionStorage / localStorage keys that belong to the signed-in account. */
const ACCOUNT_KEYS = ['storybloom-parent-verified', 'storybloom-selected-child']
const ACCOUNT_KEY_PREFIXES = ['storybloom-reading-prefs:', 'storybloom-reading-pos:']
// Deliberately kept: 'storybloom-font-size' is a device setting, not account data.

export function isAccountScopedKey(key: string): boolean {
  return ACCOUNT_KEYS.includes(key) || ACCOUNT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))
}

interface KeyValueStore {
  readonly length: number
  key(index: number): string | null
  removeItem(key: string): void
}

/** Removes every account-scoped key from a Storage-like store. Returns how many. */
export function clearAccountScopedKeys(store: KeyValueStore | null | undefined): number {
  if (!store) return 0
  const doomed: string[] = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key && isAccountScopedKey(key)) doomed.push(key)
  }
  doomed.forEach((key) => store.removeItem(key))
  return doomed.length
}

/** Only same-origin paths: a redirect target must never leave the site. */
export function safeRedirectPath(redirectTo: string | undefined): string {
  if (!redirectTo || !redirectTo.startsWith('/') || redirectTo.startsWith('//') || redirectTo.startsWith('/\\')) {
    return '/'
  }
  return redirectTo
}

/**
 * Drop the RevenueCat identity so the next parent signed in on a shared iPad
 * (or browser) doesn't inherit Premium: the native SDK's (a no-op on the web
 * and in a binary without the plugin; lib/revenuecat/client.ts gates on the
 * plugin, not on the platform) and the website's (lib/revenuecat/web.ts; the
 * hard navigation afterwards drops it too). Imported lazily so the sign-out
 * path and the node tests never load either SDK.
 */
export async function logOutPurchases(): Promise<void> {
  const [{ logoutRevenueCat }, { logoutWebBilling }] = await Promise.all([
    import('@/lib/revenuecat/client'),
    import('@/lib/revenuecat/web'),
  ])
  logoutWebBilling()
  await logoutRevenueCat()
}

export type SignOutHook = { name: string; run: () => Promise<void> }

export const PRE_SIGN_OUT_HOOKS: SignOutHook[] = [{ name: 'purchases', run: logOutPurchases }]

export interface SignOutDeps {
  hooks: SignOutHook[]
  signOut: () => Promise<unknown>
  clearClientState: () => void
  navigate: (path: string) => void
  warn?: (message: string, error?: unknown) => void
  hookTimeoutMs?: number
}

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
    promise.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** The sign-out sequence with every side effect injected. Never throws. */
export async function runSignOut(redirectTo: string | undefined, deps: SignOutDeps): Promise<void> {
  const warn = deps.warn ?? (() => {})
  const timeout = deps.hookTimeoutMs ?? HOOK_TIMEOUT_MS

  for (const hook of deps.hooks) {
    try {
      await withTimeout(Promise.resolve().then(hook.run), timeout)
    } catch (error) {
      warn(`sign-out hook "${hook.name}" failed; signing out anyway`, error)
    }
  }

  try {
    await deps.signOut()
  } catch (error) {
    warn('supabase sign-out failed; clearing local state anyway', error)
  }

  try {
    deps.clearClientState()
  } catch (error) {
    warn('clearing client state failed', error)
  }

  deps.navigate(safeRedirectPath(redirectTo))
}

/**
 * Signs the parent out on this device and hard-navigates to `redirectTo`
 * (default: the landing page). Account deletion passes its confirmation page.
 */
export async function signOutEverywhere(redirectTo = '/'): Promise<void> {
  await runSignOut(redirectTo, {
    hooks: PRE_SIGN_OUT_HOOKS,
    // Supabase's default scope ('global'), as before: revokes every session.
    signOut: () => createClient().auth.signOut(),
    clearClientState: () => {
      clearAccountScopedKeys(typeof sessionStorage === 'undefined' ? null : sessionStorage)
      clearAccountScopedKeys(typeof localStorage === 'undefined' ? null : localStorage)
    },
    navigate: (path) => window.location.assign(path),
    warn: (message, error) => console.warn(message, error),
  })
}
