'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'

/**
 * "Back" for the public legal pages. They open from inside the app (the auth
 * page, the parent area), and the iOS shell has no swipe-back, so without this
 * the only way out is the logo. Goes back in history when there is any,
 * otherwise to `fallbackHref`.
 */
export function BackLink({ fallbackHref = '/' }: { fallbackHref?: string }) {
  const router = useRouter()
  const [canGoBack, setCanGoBack] = useState(false)

  useEffect(() => {
    setCanGoBack(window.history.length > 1)
  }, [])

  const className =
    'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-semibold text-primary-600 hover:bg-primary-50'
  const label = (
    <>
      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
      </svg>
      Back
    </>
  )

  if (canGoBack) {
    return (
      <button type="button" onClick={() => router.back()} className={className}>
        {label}
      </button>
    )
  }
  return (
    <Link href={fallbackHref} className={className}>
      {label}
    </Link>
  )
}
