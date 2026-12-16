/**
 * RevenueCat Capacitor client: the fast UX path for purchases. Ported from
 * Kivi's src/lib/revenuecat/client.ts.
 *
 * The server (`subscriptions`, synced by the RevenueCat webhook) is the source
 * of truth for Premium. This opens the StoreKit / Play sheet, and the store's
 * receipt unlocks the UI at once; the webhook then syncs the server. On the
 * web there is no in-app purchase in v1 (spec D4), so everything here no-ops.
 *
 * Every call is gated on `Capacitor.isPluginAvailable('Purchases')`, not just
 * `isNativePlatform()`: the native shell loads the live site, so new web code
 * can reach an installed binary that predates the plugin.
 */
import { Capacitor } from '@capacitor/core'
import { LOG_LEVEL, PURCHASES_ERROR_CODE, Purchases, type PurchasesError } from '@revenuecat/purchases-capacitor'

let configuredFor: string | null = null
/** The configure call in flight (or finished), so a purchase can wait for it. */
let initPromise: Promise<void> | null = null

/** How long a purchase waits for a configure still in flight before giving up. */
const READY_WAIT_MS = 10_000

/** Native, and this binary has the RevenueCat plugin. */
export function purchasesAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Purchases')
}

/** The public SDK key for this platform, or null when it isn't configured. */
function apiKey(): string | null {
  const key =
    Capacitor.getPlatform() === 'ios'
      ? process.env.NEXT_PUBLIC_RC_IOS_API_KEY
      : process.env.NEXT_PUBLIC_RC_ANDROID_API_KEY
  return key?.trim() ? key.trim() : null
}

/**
 * Configure the SDK for `userId`. Idempotent per user and a no-op off native.
 * `appUserID` is ALWAYS the Supabase user id (never anonymous, never
 * `logIn`): the webhook keys `subscriptions` on it.
 */
export function initRevenueCat(userId: string): Promise<void> {
  if (!purchasesAvailable()) return Promise.resolve()
  if (configuredFor === userId && initPromise) return initPromise
  initPromise = configure(userId).catch((err: unknown) => {
    // A failed configure may be retried by the next call.
    initPromise = null
    throw err
  })
  return initPromise
}

async function configure(userId: string): Promise<void> {
  const key = apiKey()
  if (!key) {
    // A config error, not a user-facing one: the paywall says Premium can't be
    // bought on this device right now.
    console.warn('[revenuecat] public SDK key not configured for this platform')
    return
  }
  await Purchases.configure({ apiKey: key, appUserID: userId })
  if (process.env.NODE_ENV !== 'production') {
    await Purchases.setLogLevel({ level: LOG_LEVEL.DEBUG })
  }
  configuredFor = userId
}

/**
 * Drop the RevenueCat identity on sign-out, so the next parent on a shared
 * iPad doesn't inherit Premium. Called from lib/auth/signOut.ts.
 */
export async function logoutRevenueCat(): Promise<void> {
  if (!purchasesAvailable()) return
  const { isConfigured } = await Purchases.isConfigured()
  if (isConfigured && configuredFor !== null) await Purchases.logOut()
  configuredFor = null
  initPromise = null
}

/**
 * Whether the SDK is configured, waiting (up to READY_WAIT_MS) for a configure
 * still in flight. Every SDK call goes through this first: calling Purchases
 * before configure throws, which a parent tapping Subscribe straight after
 * launch would read as "purchase failed".
 */
export async function whenRevenueCatReady(): Promise<boolean> {
  if (configuredFor !== null) return true
  if (!initPromise) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, READY_WAIT_MS)
  })
  await Promise.race([initPromise.catch(() => undefined), timeout])
  clearTimeout(timer)
  return configuredFor !== null
}

/** "The parent closed the StoreKit / Play sheet": a normal outcome, not an error. */
export function isUserCancelledError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false
  const err = e as Partial<PurchasesError>
  return err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR || err.userCancelled === true
}
