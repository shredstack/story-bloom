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
