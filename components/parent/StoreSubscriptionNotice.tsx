/**
 * "Deleting your account doesn't cancel your store subscription", with where
 * to cancel. Web (RevenueCat Billing) subscriptions are the exception: we sell
 * those, so deleteAccount() cancels them first (spec Phase 6). Plain text, no outbound links: it also renders in the parent
 * area, and outbound links there would need a parental gate.
 */
export function StoreSubscriptionNotice({ className = '' }: { className?: string }) {
  return (
    <div className={`my-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 ${className}`}>
      <p className="!my-0 font-semibold">Deleting your account doesn&apos;t cancel an App Store or Google Play subscription.</p>
      <p className="!mb-0 !mt-2">
        Apple or Google keeps billing until you cancel it in the store&apos;s subscription settings:
      </p>
      <ul className="!mb-0 !mt-2 list-disc space-y-1 pl-5">
        <li>
          <strong>iPhone or iPad:</strong> Settings → your name → Subscriptions
        </li>
        <li>
          <strong>Android:</strong> Google Play → Profile → Payments &amp; subscriptions → Subscriptions
        </li>
      </ul>
      <p className="!mb-0 !mt-2">
        A subscription bought on the StoryBloom website is different: deleting your account cancels it for you, and it
        won&apos;t renew.
      </p>
    </div>
  )
}
