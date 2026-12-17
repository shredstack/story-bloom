// DRAFT privacy policy (spec Phase 2). It describes what the code does today:
// every vendor below was traced to its call site (lib/services/*, app/api/**,
// lib/email/*, globals.css, components/reading/ReadingFontLoader.tsx). When a
// feature starts sending data somewhere new, update the table here in the same
// PR. It is a starting draft, not legal advice: have it reviewed (including
// COPPA) before the store submission, and fill in the placeholders in
// lib/legal.ts.
import type { Metadata } from 'next'
import Link from 'next/link'
import { ContactEmail } from '@/components/legal/ContactEmail'
import { LegalDoc } from '@/components/legal/LegalDoc'
import { ACCOUNT_DELETION_KEPT } from '@/lib/account/copy'
import { EFFECTIVE_DATE, LEGAL_ENTITY, LEGAL_PATHS, MAILING_ADDRESS, PRODUCT_NAME } from '@/lib/legal'

export const metadata: Metadata = {
  title: `Privacy Policy · ${PRODUCT_NAME}`,
  description: `How ${PRODUCT_NAME} collects, uses, shares and deletes information.`,
}

export default function PrivacyPolicyPage() {
  return (
    <LegalDoc title="Privacy Policy" effectiveDate={EFFECTIVE_DATE}>
      <p>
        This policy explains what information {LEGAL_ENTITY} (&ldquo;we&rdquo;, &ldquo;us&rdquo;) collects when you use{' '}
        {PRODUCT_NAME} on the web or in the iPhone, iPad and Android apps, what we do with it, who it&apos;s shared with,
        and how to delete it.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>
          <strong>Accounts belong to parents.</strong> A parent or guardian creates the account and sets up a profile
          for each child. Children use {PRODUCT_NAME} under that account; they don&apos;t sign up themselves.
        </li>
        <li>
          To write stories and run the games, some of what you enter (such as your child&apos;s first name, age and
          interests), and some photos and audio, are sent to the AI providers listed below.
        </li>
        <li>
          <strong>No ads. No third-party analytics or tracking.</strong> We don&apos;t sell personal information or
          share it for advertising.
        </li>
        <li>
          You can delete your account, and everything in it, at any time. See{' '}
          <Link href={LEGAL_PATHS.deleteAccount}>how to delete your account</Link>.
        </li>
      </ul>

      <h2>Information we collect</h2>

      <h3>Your account</h3>
      <ul>
        <li>Your email address and password. Passwords are stored only in hashed form by our sign-in provider.</li>
        <li>Your optional 4-digit Parent PIN, stored only in hashed form.</li>
        <li>Your settings, such as how reading answers are checked and cash-reward amounts.</li>
      </ul>

      <h3>What you tell us about your children</h3>
      <p>For each child profile you create:</p>
      <ul>
        <li>First name (or nickname), age and reading level</li>
        <li>Favorite things and interests, and any notes you add about your child</li>
        <li>
          Optional appearance details used to draw your child in illustrations: skin tone, hair color, eye color,
          gender and pronouns
        </li>
        <li>An optional profile photo</li>
      </ul>

      <h3>What gets created while your family uses {PRODUCT_NAME}</h3>
      <ul>
        <li>Story requests, the stories written for you, and their illustrations</li>
        <li>Pets: names, the descriptions your child gives them, and their portraits</li>
        <li>
          Game and reading progress: words practiced, game sessions and results, words tapped while reading, reading
          display preferences, and cash-reward tallies
        </li>
        <li>Your child&apos;s Word List, including any pronunciations you record yourself</li>
      </ul>

      <h3>Photos</h3>
      <ul>
        <li>
          <strong>Scavenger Hunt:</strong> photos your child takes with the camera to show they found something.
        </li>
        <li>
          <strong>Sentence Shenanigans:</strong> photos of worksheets or book pages you upload so we can read the text
          from them.
        </li>
        <li>
          <strong>Illustrations you upload</strong> to inspire a story, and <strong>profile photos</strong>.
        </li>
      </ul>

      <h3>Audio</h3>
      <ul>
        <li>
          <strong>Read-aloud practice.</strong> When your child reads aloud, the app listens to check the words. If your
          device or browser can recognize speech itself, it does so, and the device or browser maker (for example Apple
          or Google) may process that audio under its own privacy terms. Otherwise, including always in the iPhone and
          iPad app, a short recording is sent to our server and on to OpenAI to turn it into text.{' '}
          <strong>We don&apos;t store these recordings.</strong>
        </li>
        <li>
          <strong>Word recordings you make</strong> on the Word List page are stored so your child can play them back.
        </li>
      </ul>

      <h3>Usage and technical information</h3>
      <ul>
        <li>
          A record of each AI feature used (for example &ldquo;a story was created&rdquo;), with technical details such
          as which AI model ran and how long it took. We use it to count free stories, apply fair-use limits and
          understand our costs. It doesn&apos;t contain the story text or your child&apos;s details.
        </li>
        <li>
          Server logs kept by our hosting provider, which include IP addresses, browser type and error details, used to
          keep the service running and secure.
        </li>
        <li>
          One sign-in cookie, plus settings saved on your device (such as the selected child and text size). We
          don&apos;t use advertising or analytics cookies.
        </li>
      </ul>

      <h2>How we use information</h2>
      <ul>
        <li>To provide {PRODUCT_NAME}: write and illustrate stories, run the games, and save your family&apos;s progress.</li>
        <li>To count free stories and, once subscriptions launch, check whether your account has Premium.</li>
        <li>To keep the service secure, prevent abuse, and fix problems.</li>
        <li>To reply when you contact us, and to send emails you ask for (such as a Parent PIN reset).</li>
      </ul>
      <p>
        We don&apos;t use your information or your children&apos;s information for advertising, and we don&apos;t sell
        it.
      </p>

      <h2>Who we share it with</h2>
      <p>
        We share information only with the service providers that run {PRODUCT_NAME} for us, and only what each one
        needs for its job:
      </p>
      {/* Scrolls sideways on narrow phones instead of squeezing three columns. */}
      <div className="-mx-4 overflow-x-auto px-4">
        <table className="min-w-[36rem]">
          <thead>
            <tr>
              <th>Provider</th>
              <th>What it receives</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Supabase</td>
              <td>Everything stored in your account: profile details, stories, progress, photos and recordings</td>
              <td>Database, sign-in, file storage, and sign-up confirmation emails</td>
            </tr>
            <tr>
              <td>Vercel</td>
              <td>Every request the app makes to our servers, and the server logs described above</td>
              <td>Hosting the website and the app&apos;s servers</td>
            </tr>
            <tr>
              <td>Anthropic (Claude)</td>
              <td>
                <strong>Stories:</strong> your child&apos;s first name, age, reading level, interests, the notes you added,
                the story request, and, if you pick one, your uploaded illustration with its title and description.
                <br />
                <strong>Scavenger Hunt:</strong> your child&apos;s photo and the clue they were given.
                <br />
                <strong>Pet chat:</strong> the pet&apos;s name, type and personality, and your child&apos;s first name.
              </td>
              <td>Writing stories, checking scavenger-hunt photos, and the pet&apos;s replies</td>
            </tr>
            <tr>
              <td>OpenAI</td>
              <td>
                <strong>Story pictures:</strong> a description of the scene, your child&apos;s first name, and the
                appearance details you chose.
                <br />
                <strong>Pet portraits:</strong> the pet&apos;s name, type and colors, and your child&apos;s description of
                it.
                <br />
                <strong>Read-aloud:</strong> short recordings of your child reading (see Audio above).
                <br />
                <strong>Say-it-aloud:</strong> single words to be spoken.
              </td>
              <td>Drawing illustrations and pet portraits, turning speech into text, and text to speech</td>
            </tr>
            <tr>
              <td>Replicate</td>
              <td>Worksheet and book-page photos you upload</td>
              <td>Reading the text in the photo</td>
            </tr>
            <tr>
              <td>Resend</td>
              <td>Your email address and a reset link</td>
              <td>Sending Parent PIN reset emails, when you ask for one</td>
            </tr>
            <tr>
              <td>Google Fonts and jsDelivr</td>
              <td>Your device&apos;s IP address and browser details, as part of serving a font file</td>
              <td>Loading the app&apos;s fonts, including the reading fonts</td>
            </tr>
            <tr>
              <td>Free Dictionary API</td>
              <td>A word you add to the Word List (only the word, sent from our server)</td>
              <td>Checking the word&apos;s spelling</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The AI providers process this information to provide each feature to us. Under their own API data policies
        they may keep it for a limited period, for example to monitor for abuse.
      </p>

      <h3>Purchases</h3>
      <p>
        Purchases in the app are handled by Apple (App Store) and Google (Google Play), and subscription status by
        RevenueCat. Apple and Google process the payment; we never receive your card details. RevenueCat receives
        purchase and subscription details linked to your {PRODUCT_NAME} account ID, so your subscription works on every
        device you sign in to.
      </p>
      <p>
        If you subscribe on the {PRODUCT_NAME} website, the checkout is provided by RevenueCat and the payment is
        processed by Stripe. They receive your email address (for receipts and to manage the subscription), your card
        details and your billing address, which is used to work out sales tax. We never receive your full card details.
        Stripe and RevenueCat keep payment records as tax and financial laws require, even after you delete your
        account.
      </p>

      <h3>When the law requires it</h3>
      <p>
        We may disclose information if the law requires it, or to protect the safety of our users or the public. If{' '}
        {PRODUCT_NAME} is ever sold or transferred, your information would move with it, still covered by this policy.
      </p>

      <h2>Links to pictures and recordings</h2>
      <p>
        Story illustrations, pet portraits, illustrations you upload, profile photos and word recordings you make are
        stored at unlisted web addresses. Anyone who has the exact link can open the file, but the links aren&apos;t
        published or listed anywhere. Scavenger Hunt photos and worksheet photos are private to your account.
      </p>

      <h2>Children&apos;s privacy</h2>
      <p>
        {PRODUCT_NAME} is made for families. Accounts are created and managed by a parent or guardian, who provides
        their children&apos;s information and decides which features to use. Children use {PRODUCT_NAME} under the
        parent&apos;s account and can&apos;t create their own. Parents can:
      </p>
      <ul>
        <li>review and change their children&apos;s profiles in the parent area;</li>
        <li>review and delete Scavenger Hunt photos;</li>
        <li>delete stories and other items in the app;</li>
        <li>
          delete the whole account, and everything in it, at any time (see{' '}
          <Link href={LEGAL_PATHS.deleteAccount}>Delete your account</Link>); and
        </li>
        <li>
          contact us at <ContactEmail /> to ask what we hold about their child or to have it deleted.
        </li>
      </ul>
      <p>We don&apos;t show children ads, and we don&apos;t use their information to build marketing profiles.</p>

      <h2>How long we keep information</h2>
      <ul>
        <li>We keep your account&apos;s information until you delete it or delete your account.</li>
        <li>Read-aloud recordings sent for transcription aren&apos;t stored by us.</li>
        <li>
          When you delete your account, we delete your account, your children&apos;s profiles and everything linked to
          them, and your stored photos, pictures and recordings, right away. Copies can remain in our providers&apos;
          backups and logs for a limited period until they&apos;re overwritten.
        </li>
        <li>{ACCOUNT_DELETION_KEPT}</li>
      </ul>

      <h2>Deleting your account</h2>
      <p>
        Sign in, open <strong>Parents → Account &amp; privacy → Delete account</strong>, and confirm. Deletion is
        immediate and can&apos;t be undone. Deleting your account doesn&apos;t cancel an App Store or Google Play
        subscription: cancel that in your store&apos;s subscription settings. A subscription bought on the website is
        cancelled for you when you delete your account. If you can&apos;t sign in, email us at{' '}
        <ContactEmail /> from your account&apos;s email address. More details:{' '}
        <Link href={LEGAL_PATHS.deleteAccount}>Delete your account</Link>.
      </p>

      <h2>Your choices and rights</h2>
      <p>
        You can see and change most of your information in the app. You can also ask us for a copy of your information,
        to correct it, or to delete it, by emailing <ContactEmail />. Depending on where you live, you may have more
        rights under local law, and we&apos;ll respond to those requests as the law requires.
      </p>

      <h2>Security</h2>
      <p>
        Information travels over encrypted connections. Database access rules limit each account to its own data, and
        passwords and Parent PINs are stored only in hashed form. No system is perfectly secure, but we work to protect
        your information.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        If we change this policy, we&apos;ll update the date at the top. If the changes are significant, we&apos;ll tell
        you in the app or by email before they take effect.
      </p>

      <h2>Contact us</h2>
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
