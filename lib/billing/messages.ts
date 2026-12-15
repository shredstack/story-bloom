/**
 * Parent-facing copy for a 402 `subscription_required`. Until the paywall sheet
 * ships (Phase 4) this is all the client shows. Pure; safe on client or server.
 */
export function subscriptionRequiredMessage(reason: unknown): string {
  switch (reason) {
    case 'daily_cap':
      return "That's a lot of stories for one day! More stories unlock tomorrow."
    case 'monthly_cap':
      return "You've reached this month's story limit. More stories unlock on the 1st."
    case 'trial_limit':
    default:
      return "You've used your free stories. StoryBloom Premium is coming soon, so check back shortly!"
  }
}
