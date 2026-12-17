// DRAFT Terms of Use (spec Phase 2). Covers Apple Guideline 3.1.2
// (auto-renewing subscription terms) and the App Store EULA expectations,
// plus fair use, AI-content and termination. A starting draft, not legal
// advice: have it reviewed, and fill in the placeholders in lib/legal.ts.
// Prices aren't printed here on purpose: the store shows the current price
// at purchase (and the paywall's SubscriptionTerms will, in Phase 4).
// Phase 6 adds website purchases, where we are the seller (Stripe, via
// RevenueCat Billing); keep that list in step with SubscriptionTerms' WebTerms.
import type { Metadata } from 'next'
import Link from 'next/link'
import { ContactEmail } from '@/components/legal/ContactEmail'
import { LegalDoc } from '@/components/legal/LegalDoc'
import { MONTHLY_STORY_CAP, DAILY_STORY_CAP, FREE_STORY_LIMIT } from '@/lib/billing/plans'
import { EFFECTIVE_DATE, GOVERNING_LAW, LEGAL_ENTITY, LEGAL_PATHS, MAILING_ADDRESS, PREMIUM_NAME, PRODUCT_NAME } from '@/lib/legal'

export const metadata: Metadata = {
  title: `Terms of Use · ${PRODUCT_NAME}`,
  description: `The terms that apply when you use ${PRODUCT_NAME}.`,
}

export default function TermsOfUsePage() {
  return (
    <LegalDoc title="Terms of Use" effectiveDate={EFFECTIVE_DATE}>
      <p>
        These Terms of Use (&ldquo;Terms&rdquo;) are an agreement between you and {LEGAL_ENTITY} (&ldquo;we&rdquo;,
        &ldquo;us&rdquo;) for your use of {PRODUCT_NAME} on the web and in the iPhone, iPad and Android apps (the
        &ldquo;Service&rdquo;). By creating an account or using the Service, you agree to these Terms and to our{' '}
        <Link href={LEGAL_PATHS.privacy}>Privacy Policy</Link>. If you don&apos;t agree, please don&apos;t use the
        Service.
      </p>

      <h2>1. Accounts are for parents and guardians</h2>
      <p>
        You must be an adult (18 or older, or the age of majority where you live) to create an account. You may let
        your children use the Service under your account, and you&apos;re responsible for their use of it. Keep your
        password private; you&apos;re responsible for activity under your account. We recommend setting a Parent PIN so
        children can&apos;t open the parent area.
      </p>

      <h2>2. Free stories and {PREMIUM_NAME}</h2>
      <p>
        Every account can create {FREE_STORY_LIMIT} stories for free, once. After that, creating new stories and
        playing the games requires {PREMIUM_NAME}, an auto-renewing subscription. Stories you&apos;ve already saved stay
        readable either way.
      </p>
      <p>
        {PREMIUM_NAME} is offered as a monthly and an annual subscription, in the {PRODUCT_NAME} app (through the App
        Store or Google Play) and on the {PRODUCT_NAME} website. When you subscribe in the app:
      </p>
      <ul>
        <li>
          Payment is charged to your Apple ID (App Store) or Google account (Google Play) when you confirm the purchase.
          The price and length of each subscription are shown before you buy.
        </li>
        <li>
          <strong>
            Your subscription renews automatically for the same period (one month or one year) unless you cancel at
            least 24 hours before the end of the current period.
          </strong>{' '}
          Your account is charged for the renewal within the 24 hours before the current period ends, at the
          then-current price.
        </li>
        <li>
          You can manage your subscription and turn off auto-renewal at any time in your App Store or Google Play
          account settings. On iPhone or iPad: <strong>Settings → your name → Subscriptions</strong>. On Android:{' '}
          <strong>Google Play → Profile → Payments &amp; subscriptions → Subscriptions</strong>.
        </li>
        <li>
          Cancelling stops the next renewal; you keep {PREMIUM_NAME} until the end of the period you paid for.
        </li>
        <li>
          <strong>Deleting your {PRODUCT_NAME} account does not cancel an App Store or Google Play subscription.</strong>{' '}
          Cancel it in your store account settings.
        </li>
        <li>
          Payments, refunds and billing problems are handled by Apple or Google under their terms. We can&apos;t issue
          refunds for store purchases ourselves.
        </li>
        <li>
          A subscription belongs to your {PRODUCT_NAME} account, so it works on every device where you sign in to that
          account, including the website.
        </li>
        <li>
          If we change the price, Apple or Google will tell you before it applies to you and, where required, ask you to
          agree to it first.
        </li>
      </ul>
      <p>When you subscribe on the {PRODUCT_NAME} website:</p>
      <ul>
        <li>
          {LEGAL_ENTITY} is the seller. Your card is charged when you confirm the purchase, through our payment
          processor, Stripe; we never see your full card details. The price and length of the subscription are shown
          before you buy, and sales tax is added where it applies.
        </li>
        <li>
          <strong>
            Your subscription renews automatically for the same period (one month or one year) until you cancel.
          </strong>{' '}
          Your card is charged for each renewal at the start of the new period, at the then-current price.
        </li>
        <li>
          You can cancel at any time in <strong>Parents → Subscription → Manage subscription</strong>, or from the link
          in any receipt email. Cancelling stops the next renewal; you keep {PREMIUM_NAME} until the end of the period
          you paid for.
        </li>
        <li>
          If an offer includes a free trial, you won&apos;t be charged until it ends, and you can cancel before then
          without paying. Each account can use a free trial once.
        </li>
        <li>
          Payments already made aren&apos;t refundable, except where the law requires it or where we decide otherwise.
          If something went wrong, contact us at <ContactEmail /> and we&apos;ll help.
        </li>
        <li>
          <strong>Deleting your {PRODUCT_NAME} account cancels a website subscription</strong>, so it won&apos;t renew.
        </li>
        <li>If we change the price, we&apos;ll email you before the new price applies to your next renewal.</li>
      </ul>

      <h2>3. Fair use</h2>
      <p>
        Stories and pictures are created by AI services that cost us money each time they run. To keep{' '}
        {PRODUCT_NAME} affordable for every family, subscriptions include up to {MONTHLY_STORY_CAP} new stories per
        calendar month and {DAILY_STORY_CAP} per day per account, and some features have their own limits on the free
        tier. The app tells you when a limit is reached and when more unlock. You agree not to use automated tools,
        shared accounts or other workarounds to get around these limits.
      </p>

      <h2>4. AI-generated content</h2>
      <p>
        Stories, illustrations, pet portraits, pet replies and photo checks are produced automatically by AI models. We
        design our instructions to keep them friendly and age-appropriate, but AI can make mistakes: a story might
        contain an error or something you&apos;d rather your child didn&apos;t read, a picture might not look as
        expected, and a scavenger-hunt check might get it wrong. Please review stories with your child, especially
        younger readers. {PRODUCT_NAME} is a reading-practice tool, not a substitute for a teacher or a reading
        assessment. If you see something inappropriate, delete it and let us know at <ContactEmail />.
      </p>

      <h2>5. Your content</h2>
      <p>
        You keep ownership of what you add to {PRODUCT_NAME}: profile details, photos, recordings and story requests.
        You give us a limited permission to store and process it, and to send it to our service providers, only to run
        the Service for you, as described in our <Link href={LEGAL_PATHS.privacy}>Privacy Policy</Link>. You confirm you
        have the right to add it. Subject to these Terms and the AI providers&apos; terms, you may use the stories and
        pictures created for your family for your own personal, non-commercial purposes.
      </p>

      <h2>6. Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>use the Service for anything unlawful, harmful or abusive;</li>
        <li>upload content you don&apos;t have the right to share, or that is sexual, violent or hateful;</li>
        <li>
          try to make the AI produce content that isn&apos;t suitable for children, or to get around its safety
          instructions;
        </li>
        <li>
          interfere with, reverse engineer, scrape or overload the Service, or access other people&apos;s accounts or
          data; or
        </li>
        <li>resell the Service or use it to build a competing product.</li>
      </ul>

      <h2>7. Ending your use, and account termination</h2>
      <p>
        You can stop using the Service and <Link href={LEGAL_PATHS.deleteAccount}>delete your account</Link> at any
        time. Deletion is immediate and permanent. We may suspend or close an account that breaks these Terms, that is
        used to abuse the Service or harm others, or when the law requires it. Where it&apos;s reasonable, we&apos;ll
        tell you first and give you a chance to fix the problem. If we stop offering {PRODUCT_NAME} altogether,
        we&apos;ll give you reasonable notice. Sections that by their nature should survive (such as 5, 9, 10 and 12)
        continue after your account ends.
      </p>

      <h2>8. Our intellectual property</h2>
      <p>
        The Service, including its software, design, characters and branding, belongs to {LEGAL_ENTITY} and its
        licensors. We give you a personal, non-transferable, revocable license to use it under these Terms.
      </p>

      <h2>9. Disclaimers</h2>
      <p>
        The Service is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without warranties of any kind,
        including fitness for a particular purpose, merchantability and non-infringement, to the extent the law allows.
        We don&apos;t promise that the Service, or AI-generated content, will always be available, accurate or free of
        errors.
      </p>

      <h2>10. Limitation of liability</h2>
      <p>
        To the extent the law allows, {LEGAL_ENTITY} isn&apos;t liable for indirect, incidental, special, consequential
        or punitive damages, or for lost data, profits or goodwill, arising from your use of the Service. Our total
        liability for any claim about the Service is limited to the amount you paid for it in the 12 months before the
        claim. Some places don&apos;t allow these limits, so they may not all apply to you.
      </p>

      <h2>11. Apple and Google</h2>
      <p>
        These Terms are between you and {LEGAL_ENTITY}, not Apple or Google. Apple and Google aren&apos;t responsible
        for the Service or its content and have no obligation to provide support for it. If you downloaded the app from
        the App Store, these Terms supplement Apple&apos;s Licensed Application End User License Agreement; where they
        conflict, Apple&apos;s terms govern your use of the iOS app to the extent required. Apple and its subsidiaries
        are third-party beneficiaries of these Terms and may enforce them against you. You confirm that you aren&apos;t
        located in a country subject to a U.S. Government embargo and aren&apos;t on a U.S. Government list of
        prohibited or restricted parties.
      </p>

      <h2>12. Governing law</h2>
      <p>
        These Terms are governed by the laws of {GOVERNING_LAW}, without regard to conflict-of-laws rules, except where
        the law where you live requires otherwise.
      </p>

      <h2>13. Changes to these Terms</h2>
      <p>
        We may update these Terms. We&apos;ll change the date at the top and, for significant changes, tell you in the
        app or by email before they take effect. If you keep using the Service after that, the new Terms apply.
      </p>

      <h2>14. Contact us</h2>
      <p>
        {LEGAL_ENTITY}
        <br />
        {MAILING_ADDRESS}
        <br />
        Email: <ContactEmail />
      </p>
    </LegalDoc>
  )
}
