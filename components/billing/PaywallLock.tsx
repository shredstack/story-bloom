'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { Button, Card } from '@/components/ui'
import type { PaywalledFeature } from '@/lib/billing/plans'
import { useBilling } from './BillingProvider'

/**
 * Wraps a game's pages (from the game folder's layout.tsx). Locked: a card
 * with "Ask a grown-up" (opens the paywall) instead of the game, so a child
 * never starts a game the server would refuse. Unlocked, or while access is
 * still loading: the game, untouched. UX only; the server's 402 is the real
 * gate, and billingFetch opens the paywall if one gets through.
 */
export function PaywallLock({ feature, children }: { feature: PaywalledFeature; children: ReactNode }) {
  const { lockFor, openPaywall } = useBilling()
  const lock = lockFor(feature)
  if (!lock.locked) return <>{children}</>

  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <Card className="py-8 text-center">
        <div className="mx-auto mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-primary-100 to-secondary-100 text-4xl">
          🔒
        </div>
        <h2 className="mb-2 text-2xl font-bold text-gray-800">Ask a grown-up</h2>
        <p className="mb-6 text-gray-600">A grown-up can unlock this game.</p>
        <div className="space-y-3 px-4">
          <Button className="w-full" size="lg" onClick={() => openPaywall('game', lock.reason)}>
            I&apos;m a grown-up
          </Button>
          <Link href="/library" className="block text-sm font-semibold text-primary-600 hover:underline">
            Read a saved story instead
          </Link>
        </div>
      </Card>
    </div>
  )
}
