'use client'

import Link from 'next/link'
import { SubscriptionSettings } from '@/components/billing/SubscriptionSettings'
import { SubscriptionTerms } from '@/components/billing/SubscriptionTerms'
import { usePlatform } from '@/lib/native/usePlatform'

/**
 * Parents → Subscription. Behind ParentPinGate (parent/layout.tsx); open even
 * when the account is locked, so a parent can always see the plan, restore,
 * or subscribe.
 */
export default function ParentSubscriptionPage() {
  const { platform } = usePlatform()
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <Link href="/parent" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-primary-600 hover:underline">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
        Parent Dashboard
      </Link>
      <h1 className="mb-6 text-3xl font-bold text-gray-800">Subscription</h1>
      <SubscriptionSettings />
      <div className="mt-6">
        <SubscriptionTerms platform={platform} />
      </div>
    </div>
  )
}
