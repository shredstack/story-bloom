/**
 * Parent-facing copy for a 402 `subscription_required`. Until the paywall sheet
 * ships (Phase 4) this is all the client shows. Pure; safe on client or server.
 *
 * Reasons are lib/billing/access.ts's AccessBlockReason. `trial_limit` is the
 * Phase 1 name for `free_stories_used`, kept so a cached client still reads it.
 */
export function subscriptionRequiredMessage(reason: unknown): string {
  switch (reason) {
    case 'daily_cap':
      return "That's a lot of stories for one day! More stories unlock tomorrow."
    case 'monthly_cap':
      return "You've reached this month's story limit. More stories unlock on the 1st."
    case 'free_limit_reached':
      return "You've used everything the free plan includes for this game. StoryBloom Premium unlocks more."
    case 'subscription_expired':
      return 'Your StoryBloom Premium subscription has ended. Your saved stories are still in the Library.'
    case 'free_stories_used':
    case 'trial_limit':
    default:
      return "You've used your free stories. Your saved stories are still in the Library."
  }
}
