'use client'

import Link from 'next/link'
import { useAuth } from '../../ProtectedLayoutClient'
import { Card } from '@/components/ui'
import { DeleteAccountSection } from '@/components/parent/DeleteAccountSection'
import { LEGAL_PATHS, PRODUCT_NAME } from '@/lib/legal'

/**
 * Parents → Account & privacy. Behind ParentPinGate (parent/layout.tsx), so
 * this is where /account/delete sends a signed-in parent.
 */
export default function ParentAccountPage() {
  const { user } = useAuth()

  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <Link href="/parent" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-primary-600 hover:underline">
        <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
        Parent Dashboard
      </Link>
      <h1 className="mb-6 text-3xl font-bold text-gray-800">Account &amp; privacy</h1>

      <Card className="mb-6 p-6">
        <h2 className="mb-1 text-lg font-bold text-gray-800">Signed in as</h2>
        <p className="break-all text-gray-600">{user.email}</p>
      </Card>

      <Card className="mb-6 p-6">
        <h2 className="mb-2 text-lg font-bold text-gray-800">Privacy and terms</h2>
        <p className="mb-3 text-sm text-gray-600">
          What {PRODUCT_NAME} collects, which services help run it, and the terms of use.
        </p>
        <div className="flex flex-wrap gap-4 text-sm font-semibold">
          <Link href={LEGAL_PATHS.privacy} className="text-primary-600 underline underline-offset-2">
            Privacy Policy
          </Link>
          <Link href={LEGAL_PATHS.terms} className="text-primary-600 underline underline-offset-2">
            Terms of Use
          </Link>
        </div>
      </Card>

      <DeleteAccountSection />
    </div>
  )
}
