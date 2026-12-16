import type { Metadata } from 'next'
import Link from 'next/link'
import { ContactEmail } from '@/components/legal/ContactEmail'
import { LegalDoc } from '@/components/legal/LegalDoc'
import { StoreSubscriptionNotice } from '@/components/parent/StoreSubscriptionNotice'
import { ACCOUNT_DELETION_ITEMS, ACCOUNT_DELETION_KEPT } from '@/lib/account/copy'
import { LEGAL_PATHS, PRODUCT_NAME } from '@/lib/legal'
import { createClient } from '@/lib/supabase/server'

export const metadata: Metadata = {
  title: `Delete your account · ${PRODUCT_NAME}`,
  description: `How to delete your ${PRODUCT_NAME} account and what gets deleted.`,
}

// Reads the session to choose what to show.
export const dynamic = 'force-dynamic'

/**
 * The public account-deletion page (Google Play's account-deletion URL, linked
 * from the privacy policy). It never deletes anything itself: a signed-in
 * parent is sent to the parent area, so deletion still goes through the
 * parental gate. Also the landing page after a deletion (?deleted=1).
 */
export default async function DeleteAccountInfoPage({
  searchParams,
}: {
  searchParams: Promise<{ deleted?: string }>
}) {
  const { deleted } = await searchParams
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (deleted === '1' && !user) {
    return (
      <LegalDoc title="Your account has been deleted">
        <p>
          Your {PRODUCT_NAME} account, your children&apos;s profiles and everything in them have been permanently
          deleted. Thank you for reading with us.
        </p>
        <StoreSubscriptionNotice />
        <p>
          <Link href="/">Back to {PRODUCT_NAME}</Link>
        </p>
      </LegalDoc>
    )
  }

  return (
    <LegalDoc title={`Delete your ${PRODUCT_NAME} account`}>
      {user ? (
        <div className="my-6 rounded-xl border border-primary-200 bg-primary-50 p-4">
          <p className="!mt-0">
            You&apos;re signed in. Account deletion is in the parent area, so you may be asked for your Parent PIN
            first. To confirm, you&apos;ll enter your {PRODUCT_NAME} password.
          </p>
          <Link
            href={LEGAL_PATHS.parentAccount}
            className="mt-1 inline-block rounded-xl bg-primary-500 px-5 py-2.5 !text-white !no-underline shadow hover:bg-primary-600"
          >
            Go to Account &amp; privacy
          </Link>
        </div>
      ) : (
        <>
          <h2>How to delete your account</h2>
          <ol>
            <li>
              <Link href="/auth">Sign in</Link> to {PRODUCT_NAME} on the web, or in the iPhone, iPad or Android app.
            </li>
            <li>
              Open <strong>Parents</strong> (enter your Parent PIN if you set one).
            </li>
            <li>
              Choose <strong>Account &amp; privacy</strong>, then <strong>Delete account</strong>.
            </li>
            <li>
              Enter your password and type <strong>DELETE</strong> to confirm. Your account is deleted right away.
            </li>
          </ol>
          <p>
            Can&apos;t sign in? Email <ContactEmail /> from the email address on your account and we&apos;ll delete it
            for you.
          </p>
        </>
      )}

      <h2>What gets deleted</h2>
      <p>Deleting your account permanently deletes, immediately:</p>
      <ul>
        {ACCOUNT_DELETION_ITEMS.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>{ACCOUNT_DELETION_KEPT}</p>
      <p>
        This can&apos;t be undone. Copies can remain in our service providers&apos; backups and logs for a limited period
        until they&apos;re overwritten. See our <Link href={LEGAL_PATHS.privacy}>Privacy Policy</Link>.
      </p>

      <h2>Subscriptions</h2>
      <StoreSubscriptionNotice />
    </LegalDoc>
  )
}
