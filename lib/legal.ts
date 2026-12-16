/**
 * Facts the Privacy Policy, Terms of Use and account-deletion pages print.
 *
 * ⚠️ PLACEHOLDERS: every value in square brackets below must be filled in by
 * Sarah before the store submission (spec Phase 2 notes). The pages show a
 * "draft" notice while any placeholder remains (see LEGAL_DRAFT), and
 * `npm run launch:check` fails on them.
 *
 * Everything here is printed on public pages and committed to a public repo.
 */

import { BRAND } from './brand'

/** The seller / legal entity (spec decision D9): the developer accounts' legal name. */
export const LEGAL_ENTITY = 'Sarah Dorich'
/** Contact for privacy requests and support. Not a personal address. */
export const CONTACT_EMAIL = 'shredstacksarah@gmail.com'
export const MAILING_ADDRESS = '487 E 12600 S, Draper, UT 84020'
/** When the current text takes effect, e.g. 'January 15, 2027'. */
export const EFFECTIVE_DATE = '[EFFECTIVE DATE]'
/** The terms' governing-law jurisdiction, e.g. 'the State of Utah, United States'. */
export const GOVERNING_LAW = 'the State of Utah, United States'

/** Names come from lib/brand.ts, so a rename is one file. */
export const PRODUCT_NAME = BRAND.productName
export const PREMIUM_NAME = BRAND.premiumName
export const SITE_URL = BRAND.siteUrl

export const LEGAL_PATHS = {
  privacy: '/privacy',
  terms: '/terms',
  deleteAccount: '/account/delete',
  /** Who the app is for: the App Store "Age Suitability URL". */
  ages: '/ages',
  /** Where a signed-in parent deletes the account (behind the parental gate). */
  parentAccount: '/parent/account',
} as const

export function isPlaceholder(value: string): boolean {
  return /^\[.*\]$/.test(value.trim())
}

export const LEGAL_PLACEHOLDERS: { name: string; value: string }[] = [
  { name: 'LEGAL_ENTITY', value: LEGAL_ENTITY },
  { name: 'CONTACT_EMAIL', value: CONTACT_EMAIL },
  { name: 'MAILING_ADDRESS', value: MAILING_ADDRESS },
  { name: 'EFFECTIVE_DATE', value: EFFECTIVE_DATE },
  { name: 'GOVERNING_LAW', value: GOVERNING_LAW },
].filter((p) => isPlaceholder(p.value))

/** True while any placeholder above is unfilled. */
export const LEGAL_DRAFT = LEGAL_PLACEHOLDERS.length > 0
