'use client'

import { useEffect } from 'react'
import { BRAND } from '@/lib/brand'

export type Notice =
  | { kind: 'confirming' }
  | { kind: 'confirmed' }
  /** The store said yes, the server never did (about 30 s). */
  | { kind: 'not_confirmed' }
  | { kind: 'info'; message: string }
  | { kind: 'error'; message: string }

/**
 * The one status line for purchases and restores, pinned to the bottom of
 * the screen so it survives the paywall closing. The app has no toast
 * library; this is the whole of it.
 */
export function PurchaseNotice({
  notice,
  busy,
  onRestore,
  onDismiss,
}: {
  notice: Notice
  busy: boolean
  onRestore: () => void
  onDismiss: () => void
}) {
  useEffect(() => {
    if (notice.kind !== 'confirmed' && notice.kind !== 'info') return
    const timer = setTimeout(onDismiss, 5000)
    return () => clearTimeout(timer)
  }, [notice, onDismiss])

  const tone =
    notice.kind === 'error' || notice.kind === 'not_confirmed'
      ? 'border-amber-300 bg-amber-50 text-amber-900'
      : 'border-primary-200 bg-white text-gray-800'

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      <div role="status" aria-live="polite" className={`pointer-events-auto w-full max-w-md rounded-2xl border p-4 shadow-xl ${tone}`}>
        {notice.kind === 'confirming' && (
          <p className="flex items-center gap-3 text-sm font-medium">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary-500 border-t-transparent" aria-hidden />
            Finishing your purchase…
          </p>
        )}
        {notice.kind === 'confirmed' && (
          <p className="text-sm font-semibold">Welcome to {BRAND.premiumName}! 🌱 New stories and every game are unlocked.</p>
        )}
        {notice.kind === 'not_confirmed' && (
          <>
            <p className="text-sm font-semibold">Your purchase hasn&apos;t reached your account yet.</p>
            <p className="mt-1 text-sm">Tap Restore and we&apos;ll check with the store again.</p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={onRestore}
                disabled={busy}
                className="rounded-xl bg-primary-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                Restore
              </button>
              <button type="button" onClick={onDismiss} className="rounded-xl px-4 py-2 text-sm font-semibold text-gray-600">
                Later
              </button>
            </div>
          </>
        )}
        {(notice.kind === 'info' || notice.kind === 'error') && (
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm">{notice.message}</p>
            <button type="button" onClick={onDismiss} className="text-sm font-semibold text-gray-500" aria-label="Dismiss">
              ✕
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
