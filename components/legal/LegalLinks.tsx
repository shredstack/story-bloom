import Link from 'next/link'
import { LEGAL_PATHS } from '@/lib/legal'

/**
 * Privacy Policy · Terms of Use · Ages & safety, for footers and the parent area. Internal
 * links, so no parental gate is needed.
 */
export function LegalLinks({ className = '' }: { className?: string }) {
  return (
    <nav aria-label="Legal" className={`flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs ${className}`}>
      <Link href={LEGAL_PATHS.privacy} className="underline underline-offset-2 hover:text-primary-600">
        Privacy Policy
      </Link>
      <Link href={LEGAL_PATHS.terms} className="underline underline-offset-2 hover:text-primary-600">
        Terms of Use
      </Link>
      <Link href={LEGAL_PATHS.ages} className="underline underline-offset-2 hover:text-primary-600">
        Ages &amp; safety
      </Link>
    </nav>
  )
}
