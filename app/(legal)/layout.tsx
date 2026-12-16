import Image from 'next/image'
import Link from 'next/link'
import { BackLink } from '@/components/legal/BackLink'
import { LegalLinks } from '@/components/legal/LegalLinks'
import { LEGAL_DRAFT, LEGAL_ENTITY, PRODUCT_NAME } from '@/lib/legal'

/**
 * Public chrome for /privacy, /terms, /account/delete and /ages. Outside
 * (protected) and not in the middleware's protected list, so all four render
 * signed out:
 * App Store and Play reviewers open them without an account, and Play links
 * to /account/delete. Reader width, no app header.
 */
export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3 px-4 py-4">
        <BackLink fallbackHref="/" />
        <Link href="/" className="flex items-center gap-2" aria-label={`${PRODUCT_NAME} home`}>
          <Image src="/storybloom_logo.png" alt="" width={40} height={40} className="rounded-full" />
          <span className="text-lg font-bold bg-gradient-to-r from-primary-600 to-secondary-600 bg-clip-text text-transparent">
            {PRODUCT_NAME}
          </span>
        </Link>
      </header>

      {LEGAL_DRAFT && (
        <div className="mx-auto w-full max-w-3xl px-4">
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Draft: some details on this page (in square brackets) haven&apos;t been filled in yet.
          </p>
        </div>
      )}

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">{children}</main>

      <footer
        className="border-t border-gray-200 py-6 text-gray-500"
        style={{ paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto flex max-w-3xl flex-col items-center gap-2 px-4 text-xs">
          <LegalLinks />
          <span>© {LEGAL_ENTITY}</span>
        </div>
      </footer>
    </div>
  )
}
