'use client'

import type { ReactNode } from 'react'
import { PaywallLock } from '@/components/billing/PaywallLock'

/** Word Rescue is paywalled once the free stories are used (lib/billing/plans.ts). */
export default function Layout({ children }: { children: ReactNode }) {
  return <PaywallLock feature="word_rescue">{children}</PaywallLock>
}
