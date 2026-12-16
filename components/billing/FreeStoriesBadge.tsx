'use client'

import { useBilling } from './BillingProvider'

/**
 * "2 free stories left", next to the dashboard's Generate buttons. Shows only
 * on the free tier, and only where the paywall UI is active (see
 * lib/billing/paywall.ts → paywallActive).
 */
export function FreeStoriesBadge({ className = '' }: { className?: string }) {
  const { freeStoriesLeft } = useBilling()
  if (freeStoriesLeft === null) return null
  const text =
    freeStoriesLeft === 0
      ? 'No free stories left'
      : `${freeStoriesLeft} free ${freeStoriesLeft === 1 ? 'story' : 'stories'} left`
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full bg-white/80 px-3 py-1 text-sm font-semibold text-primary-700 shadow-sm ${className}`}
    >
      <span aria-hidden>🌱</span>
      {text}
    </span>
  )
}
