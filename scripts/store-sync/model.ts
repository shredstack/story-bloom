/**
 * The normalized shape each adapter reads its console into, and the plan
 * `plan()` computes from it. Everything here is plain data so `plan()` stays
 * pure and testable without a network.
 */
import type {
  MarketPrices,
  StoreMarket,
  StorePeriod,
  StoreTrial,
} from "../../lib/billing/store-catalog";

/** A live price per market; null where none is set. */
export type LivePrices = Record<StoreMarket, number | null>;

/** Apple names territories with three letters. */
export const APPLE_TERRITORY: Record<StoreMarket, string> = { US: "USA" };

export interface Localization {
  id: string;
  locale: string;
  name: string;
  description: string | null;
}

// ── App Store Connect ───────────────────────────────────────────────────────

/** States Apple reports once a subscription has been approved at least once. */
export const APPLE_APPROVED_STATES = new Set([
  "APPROVED",
  "DEVELOPER_REMOVED_FROM_SALE",
  "REMOVED_FROM_SALE",
]);

/**
 * Apple's state for a subscription that can't yet be submitted for review.
 * The App Store Connect website shows such a product as "Prepare for
 * Submission" with no banner, so the reason only surfaces when the product is
 * added to a review submission (`npm run store:review-items` prints it).
 */
export const APPLE_MISSING_METADATA = "MISSING_METADATA";

/**
 * Who can buy a subscription on Apple. Every StoryBloom subscription is one
 * parent account's, unlocked on that account through RevenueCat, so Apple sells
 * it one seat at a time on the App Store only. A multiseat purchase, or a sale
 * through Apple Business or Apple School Manager (which sell seats only), would
 * bill an organisation for seats that never reach anyone's account.
 *
 * Apple turns multiseat on by default and accepts these attributes on update
 * only, never on create. Removing a market after approval needs the Account
 * Holder, so for an approved subscription the plan reports it as manual.
 */
export const APPLE_PURCHASE_OPTIONS = {
  multiSeatStatus: "DISABLED",
  marketSettings: ["APP_STORE"],
} as const;

/** Version states whose metadata can still be edited. */
export const APPLE_EDITABLE_VERSION_STATES = new Set([
  "PREPARE_FOR_SUBMISSION",
  "REJECTED",
  "DEVELOPER_REJECTED",
]);

/** Apple's introductory-offer lengths for the catalog's free trials. */
export const APPLE_TRIAL_DURATION: Record<StoreTrial, string> = {
  P3D: "THREE_DAYS",
  P1W: "ONE_WEEK",
  P2W: "TWO_WEEKS",
  P1M: "ONE_MONTH",
};

/**
 * One of a subscription's introductory offers that hasn't ended (the adapter
 * drops expired ones, so `plan()` stays free of the clock).
 */
export interface AppleIntroOffer {
  id: string;
  /** Apple territory id, e.g. `USA`. */
  territory: string;
  /** `FREE_TRIAL`, `PAY_AS_YOU_GO` or `PAY_UP_FRONT`. */
  offerMode: string;
  /** Apple's duration enum, e.g. `ONE_WEEK`. */
  duration: string;
  /** Null = already running. */
  startDate: string | null;
}

export interface AppleSubscription {
  id: string;
  productId: string;
  groupId: string;
  /** Apple's internal reference name. */
  referenceName: string;
  /** `ONE_MONTH` / `ONE_YEAR` mapped to ISO; anything else verbatim. */
  period: StorePeriod | string | null;
  groupLevel: number | null;
  state: string;
  /**
   * Apple's purchase options: `multiSeatStatus` and the sorted `marketSettings`.
   * Null when Apple's response doesn't carry them.
   */
  purchaseOptions: { multiSeatStatus: string; marketSettings: string[] } | null;
  /** The newest metadata version, if any. Localizations are written to an editable one. */
  version: { id: string; state: string } | null;
  localizations: Localization[];
  /** Today's customer price in each market. */
  prices: LivePrices;
  /**
   * Every Apple territory with a price today, sorted. Apple won't review a
   * subscription until every territory has one, even those it isn't sold in.
   */
  pricedTerritories: string[];
  /** Where it can be bought (Apple territory ids), and whether new territories open by themselves. */
  availability: { id: string; territories: string[]; availableInNewTerritories: boolean } | null;
  hasReviewScreenshot: boolean;
  /** Introductory offers that haven't ended. */
  introOffers: AppleIntroOffer[];
}

export interface AppleGroup {
  id: string;
  referenceName: string;
  localizations: (Localization & { customAppName: string | null })[];
}

export interface ObservedApple {
  appId: string | null;
  /** Every subscription price point per market, ascending; null when no subscription exists to read it from. */
  priceLadders: Record<StoreMarket, number[]> | null;
  /** Every App Store territory id, sorted; empty when the app doesn't exist. */
  territories: string[];
  groups: AppleGroup[];
  subscriptions: AppleSubscription[];
}

// ── Google Play ─────────────────────────────────────────────────────────────

/** Play's ISO 8601 spelling of each catalog trial (Play counts weeks in days). */
export const PLAY_TRIAL_DURATION: Record<StoreTrial, string> = {
  P3D: "P3D",
  P1W: "P7D",
  P2W: "P14D",
  P1M: "P1M",
};

/** A Play duration as the catalog's trial, when it is one; null otherwise. */
export function playDurationAsTrial(duration: string | null): StoreTrial | null {
  if (!duration) return null;
  const normal = duration === "P1W" ? "P7D" : duration === "P2W" ? "P14D" : duration;
  const match = (Object.entries(PLAY_TRIAL_DURATION) as [StoreTrial, string][]).find(
    ([, play]) => play === normal
  );
  return match ? match[0] : null;
}

/**
 * The offer id the sync gives a free trial of `trial` (lower-case, as Play
 * requires). Offers with this prefix are the sync's; any other is left alone.
 */
export const PLAY_TRIAL_OFFER_PREFIX = "free-trial-";
export function playTrialOfferId(trial: StoreTrial): string {
  return `${PLAY_TRIAL_OFFER_PREFIX}${PLAY_TRIAL_DURATION[trial].slice(1).toLowerCase()}`;
}

export interface PlayOffer {
  offerId: string;
  state: "DRAFT" | "ACTIVE" | "INACTIVE" | string;
  /**
   * The free first phase's duration as Play spells it, when the offer starts
   * with a free phase in every catalog market; null for any other offer.
   */
  freePhase: string | null;
}

export interface PlayBasePlan {
  basePlanId: string;
  state: "DRAFT" | "ACTIVE" | "INACTIVE" | string;
  billingPeriod: string | null;
  prices: LivePrices;
  /** Regions open to new subscribers. */
  availableRegions: string[];
  /** Whether Play's "other regions" (any region it adds later) are open to new subscribers. */
  otherRegionsAvailable: boolean;
  /** The base plan's offers (free trials and any others). */
  offers: PlayOffer[];
}

export interface PlaySubscription {
  productId: string;
  listings: { languageCode: string; title: string; description: string | null }[];
  basePlans: PlayBasePlan[];
}

export interface ObservedGoogle {
  subscriptions: PlaySubscription[];
}

// ── RevenueCat ──────────────────────────────────────────────────────────────

/** RevenueCat's app type for RevenueCat Billing (web checkout on Stripe). */
export const RC_BILLING_APP_TYPE = "rc_billing";

export interface RcApp {
  id: string;
  type: string;
  /** App Store bundle id or Play package name. Null for a RevenueCat Billing app. */
  storeId: string | null;
  /**
   * Whether RevenueCat holds the store credentials it needs to validate
   * purchases (App Store: the In-App Purchase key and the App Store Connect API
   * key; Play: the service-account JSON; RevenueCat Billing: a connected Stripe
   * account). Null for other app types.
   */
  credentialsConfigured: boolean | null;
  /** RevenueCat Billing only: the name on checkout, receipts and emails. */
  appName?: string | null;
  /** RevenueCat Billing only: the reply-to address on its customer emails. */
  supportEmail?: string | null;
}

/** RevenueCat never returns a webhook's `authorization_header`, so it isn't here. */
export interface RcWebhook {
  id: string;
  url: string;
  /** Null sends both production and sandbox events. */
  environment: string | null;
  /** Null sends every event type. */
  eventTypes: string[] | null;
  /** Null sends every app's events. */
  appId: string | null;
}

/** Where RevenueCat posts purchase events: production's webhook route. */
export const RC_WEBHOOK_URL = "https://story-bloom.shredstack.net/api/revenuecat/webhook";

export interface RcProduct {
  id: string;
  appId: string;
  storeIdentifier: string;
  state: string;
  /**
   * The subscription period (ISO 8601) when RevenueCat reports one (it does
   * for RevenueCat Billing products); null when it doesn't.
   */
  duration?: string | null;
}

export interface RcEntitlement {
  id: string;
  lookupKey: string;
  /** RevenueCat product ids attached. */
  productIds: string[];
}

export interface RcPackage {
  id: string;
  lookupKey: string;
  productIds: string[];
}

export interface RcOffering {
  id: string;
  lookupKey: string;
  isCurrent: boolean;
  packages: RcPackage[];
}

export interface ObservedRevenueCat {
  apps: RcApp[];
  products: RcProduct[];
  entitlements: RcEntitlement[];
  offerings: RcOffering[];
  webhooks: RcWebhook[];
}

export interface Observed {
  apple?: ObservedApple;
  google?: ObservedGoogle;
  revenuecat?: ObservedRevenueCat;
}

// ── The plan ────────────────────────────────────────────────────────────────

export type ConsoleKey = "apple" | "google" | "revenuecat";

/**
 * What `apply` would do. Each action names everything its adapter needs,
 * so applying never re-derives intent from the catalog.
 */
export type Action =
  // Apple
  | { kind: "apple.group.create"; groupKey: string; referenceName: string }
  | { kind: "apple.group.rename"; groupId: string; referenceName: string }
  | { kind: "apple.groupLocalization.upsert"; groupKey: string; locale: string; name: string }
  | {
      kind: "apple.subscription.create";
      productId: string;
      groupKey: string;
      referenceName: string;
      period: StorePeriod;
      groupLevel: number;
    }
  | {
      kind: "apple.subscription.update";
      productId: string;
      groupLevel?: number;
      period?: StorePeriod;
    }
  | {
      kind: "apple.localization.upsert";
      productId: string;
      locale: string;
      name: string;
      description: string;
    }
  /** One seat, App Store only (`APPLE_PURCHASE_OPTIONS`). */
  | { kind: "apple.purchaseOptions.set"; productId: string }
  /** Available in exactly the catalog's markets, and never in new territories. */
  | { kind: "apple.availability.set"; productId: string }
  | {
      kind: "apple.price.set";
      productId: string;
      market: StoreMarket;
      price: number;
      preserveCurrentPrice: boolean;
    }
  /**
   * Price every territory that has no price at Apple's equivalent of the US
   * price point at `usdPrice` (what the website's "all territories" does).
   * Apple requires a price everywhere before review; availability still sells
   * in the catalog's markets only, so these prices are never charged. The
   * territories are read at apply time, so the fingerprint stays short.
   */
  | { kind: "apple.price.fillTerritories"; productId: string; usdPrice: number }
  | { kind: "apple.screenshot.upload"; productId: string; path: string }
  /** A free-trial introductory offer in one territory, starting now, with no end date. */
  | { kind: "apple.introOffer.create"; productId: string; territory: string; trial: StoreTrial }
  // Google
  | {
      kind: "google.subscription.upsert";
      productId: string;
      basePlanId: string;
      period: StorePeriod;
      prices: MarketPrices;
      /** True when a market's price changes (or is set for the first time). */
      setPrice: boolean;
      listings: { languageCode: string; title: string; description: string }[];
    }
  | { kind: "google.basePlan.activate"; productId: string; basePlanId: string }
  /**
   * A free-trial offer on the base plan, in the catalog's markets, for anyone
   * who has never subscribed to anything in the app. Created as a draft.
   */
  | {
      kind: "google.offer.create";
      productId: string;
      basePlanId: string;
      offerId: string;
      trial: StoreTrial;
    }
  | { kind: "google.offer.activate"; productId: string; basePlanId: string; offerId: string }
  // RevenueCat
  | {
      kind: "rc.product.create";
      appId: string;
      storeIdentifier: string;
      displayName: string;
    }
  | { kind: "rc.entitlement.create"; lookupKey: string; displayName: string }
  | { kind: "rc.entitlement.attach"; lookupKey: string; storeIdentifiers: RcProductRef[] }
  | { kind: "rc.offering.create"; lookupKey: string; displayName: string }
  | { kind: "rc.offering.makeCurrent"; lookupKey: string }
  | {
      kind: "rc.package.create";
      offering: string;
      lookupKey: string;
      displayName: string;
      position: number;
    }
  | {
      kind: "rc.package.attach";
      offering: string;
      lookupKey: string;
      product: RcProductRef;
      /** RevenueCat product ids on the same app to detach first: a package sells one product per app. */
      replaces: string[];
    }
  /**
   * Point the webhook at `url` and send it every event, from both environments
   * and every app. Never touches its Authorization header (`npm run store:secrets`).
   */
  | { kind: "rc.webhook.update"; webhookId: string; url: string };

/** A RevenueCat product named by app and store identifier, resolved to an id at apply time. */
export interface RcProductRef {
  appId: string;
  storeIdentifier: string;
}

export type StepStatus =
  /** Apply would make this change. */
  | "change"
  /** The plan can't be applied until this is fixed (catalog edit or console fix). Fails the check. */
  | "blocker"
  /** Outside the sync's reach; a person does it. Reported, doesn't fail the check. */
  | "manual"
  /** In the console but not the catalog; left alone. */
  | "extra"
  | "info";

export interface Step {
  console: ConsoleKey;
  status: StepStatus;
  /** What it's about: a product id, group, offering. */
  target: string;
  /** One line a person can read. */
  message: string;
  action?: Action;
}

export interface Plan {
  steps: Step[];
  /** Consoles skipped (credentials absent or `--only`), with why. */
  skipped: { console: ConsoleKey; reason: string }[];
}
