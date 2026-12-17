/**
 * What account deletion removes, in parents' words. Shared by the in-app
 * DeleteAccountSection and the public /account/delete page so they can't
 * drift apart. Keep it in step with lib/account/storage.ts and the FK audit
 * in the spec's Phase 2 notes.
 */
export const ACCOUNT_DELETION_ITEMS = [
  'Your account, email address, settings and Parent PIN',
  "All of your children's profiles, including profile photos",
  'All stories and their illustrations, and illustrations you uploaded',
  'Pets and pet portraits',
  'Game and reading progress, Word Lists and cash-reward records',
  'Scavenger Hunt photos, worksheet photos and word recordings',
] as const

/**
 * The one thing kept after deletion (spec Phase 5, free-tier tombstones:
 * supabase/migrations/20261216133247_free_tier_tombstones.sql). Shown wherever
 * the list above is, and in the Privacy Policy.
 */
export const ACCOUNT_DELETION_KEPT =
  "We keep one thing: a one-way scrambled code (a hash) made from your email address, with how many of the free stories and free game turns were used. It can't be turned back into your email. It only stops the free stories from starting over if an account is made again with the same email."

