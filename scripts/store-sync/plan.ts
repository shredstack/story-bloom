/**
 * `plan(catalog, observed)`: compares the consoles with the catalog and lists
 * every change `apply` would make, every blocker that stops it, and what is
 * left alone. Pure — no network, no clock, no filesystem — so it is unit-tested.
 *
 * Safety rules it encodes (docs/runbooks/app-store-launch-setup.md):
 *  - Nothing is ever deleted, archived or deactivated: console-only items are `extra`.
 *  - Legacy products are never created, edited, priced or offered; a missing one is a blocker.
 *  - A `for_sale` price changes only with `priceChange.from` equal to today's live prices.
 *  - A catalog price that isn't an App Store price point is a blocker naming the nearest ones.
 *  - Products are sold in the catalog's markets only (the US), at the exact catalog price.
 *  - On Apple, every other territory gets a price once (Apple's equivalent of the US price),
 *    because Apple reviews nothing with a territory unpriced. Those prices are never changed.
 */
import {
  MARKET_PRICE,
  STORE_MARKETS,
  marketPrice,
  type MarketPrices,
  type SoldStoreProduct,
  type StoreCatalog,
  type StoreGroupKey,
  type StoreMarket,
  type StorePeriod,
  type StoreProduct,
} from "../../lib/billing/store-catalog";
import { groupDisplayName, storeListing } from "../../lib/billing/store-listing";
import {
  APPLE_APPROVED_STATES,
  APPLE_MISSING_METADATA,
  APPLE_PURCHASE_OPTIONS,
  APPLE_TERRITORY,
  RC_WEBHOOK_URL,
  type AppleSubscription,
  type ConsoleKey,
  type Observed,
  type ObservedApple,
  type ObservedGoogle,
  type ObservedRevenueCat,
  type RcApp,
  type RcProductRef,
  type Step,
} from "./model";

const PERIOD_WORD: Record<StorePeriod, string> = { P1M: "monthly", P1Y: "annual" };

function sold(catalog: StoreCatalog): SoldStoreProduct[] {
  return catalog.products.filter((p): p is SoldStoreProduct => p.status !== "legacy");
}

function legacy(catalog: StoreCatalog): StoreProduct[] {
  return catalog.products.filter((p) => p.status === "legacy");
}

const money = (n: number) => `$${n.toFixed(2)}`;
const priced = (market: StoreMarket, n: number) =>
  `${n.toFixed(2)} ${MARKET_PRICE[market].currency}`;

/** The catalog's price in a market. */
export function catalogPrice(product: SoldStoreProduct, market: StoreMarket): number {
  return marketPrice(product, market);
}

/** The catalog's prices, one field per market, as a store action carries them. */
function catalogPrices(product: SoldStoreProduct): MarketPrices {
  return Object.fromEntries(
    STORE_MARKETS.map((m) => [MARKET_PRICE[m].field, marketPrice(product, m)])
  ) as unknown as MarketPrices;
}

/** The two ladder points either side of `usd` (or the exact one). */
export function nearestPricePoints(ladder: readonly number[], usd: number): number[] {
  const cents = Math.round(usd * 100);
  const exact = ladder.find((p) => Math.round(p * 100) === cents);
  if (exact !== undefined) return [exact];
  const below = ladder.filter((p) => p < usd).at(-1);
  const above = ladder.find((p) => p > usd);
  return [below, above].filter((p): p is number => p !== undefined);
}

const samePrice = (a: number | null, b: number) =>
  a !== null && Math.round(a * 100) === Math.round(b * 100);

/**
 * The price rule shared by both stores, for one market. Returns a blocker
 * message, or whether to set the price and whether existing subscribers keep theirs.
 */
export function priceDecision(
  product: SoldStoreProduct,
  market: StoreMarket,
  live: number | null
): { blocker: string } | { set: false; info?: string } | { set: true; preserve: boolean } {
  const wanted = catalogPrice(product, market);
  const ack = product.priceChange?.from;
  if (live === null) return { set: true, preserve: false };
  if (samePrice(live, wanted)) {
    return ack
      ? { set: false, info: `priceChange applied; remove it from the catalog` }
      : { set: false };
  }
  if (product.status === "draft") return { set: true, preserve: false };
  if (!ack) {
    return {
      blocker: `live ${market} price is ${priced(market, live)}, catalog says ${priced(market, wanted)}: a for_sale price change needs priceChange: { from: { ${STORE_MARKETS.map((m) => MARKET_PRICE[m].field).join(", ")} } } with today's live prices`,
    };
  }
  const acknowledged = catalogPrice({ ...product, ...ack }, market);
  if (!samePrice(live, acknowledged)) {
    return {
      blocker: `priceChange.from says ${priced(market, acknowledged)} but the live ${market} price is ${priced(market, live)}: the acknowledgement is stale`,
    };
  }
  return { set: true, preserve: true };
}

/** One market's price decision as plan steps (a blocker, an info, or a price change). */
function priceSteps(
  product: SoldStoreProduct,
  market: StoreMarket,
  live: number | null
): { blocker?: string; info?: string; set?: { preserve: boolean; message: string } } {
  const decision = priceDecision(product, market, live);
  if ("blocker" in decision) return { blocker: decision.blocker };
  if (!decision.set) return { info: decision.info };
  const wanted = catalogPrice(product, market);
  return {
    set: {
      preserve: decision.preserve,
      message: `${market} price ${live === null ? "unset" : priced(market, live)} → ${priced(market, wanted)}${decision.preserve ? ", existing subscribers keep theirs" : ""}`,
    },
  };
}

// ── Apple ───────────────────────────────────────────────────────────────────

/** The Apple group a catalog group maps to: the one holding its products, else the one with its reference name. */
export function matchAppleGroup(
  catalog: StoreCatalog,
  apple: ObservedApple,
  key: StoreGroupKey
): { observedId: string | null; memberGroupCount: number } {
  const group = catalog.groups.find((g) => g.key === key);
  const memberGroupIds = new Set(
    catalog.products
      .filter((p) => p.group === key)
      .flatMap((p) => apple.subscriptions.filter((s) => s.productId === p.id).map((s) => s.groupId))
  );
  const observed =
    apple.groups.find((g) => memberGroupIds.has(g.id)) ??
    apple.groups.find((g) => g.referenceName === group?.appleReferenceName);
  return { observedId: observed?.id ?? null, memberGroupCount: memberGroupIds.size };
}

/**
 * Apple's internal reference name must be unique across every in-app purchase
 * in the app, including retired drafts, so it is the product id: unique and permanent.
 */
function appleReferenceName(product: SoldStoreProduct): string {
  return product.id;
}

function planApple(catalog: StoreCatalog, apple: ObservedApple): Step[] {
  const steps: Step[] = [];
  const add = (s: Omit<Step, "console">) => steps.push({ console: "apple", ...s });

  if (!apple.appId) {
    add({
      status: "blocker",
      target: catalog.appBundleId,
      message: "no App Store app with this bundle id",
    });
    return steps;
  }

  const byProductId = new Map(apple.subscriptions.map((s) => [s.productId, s]));

  // Groups: matched by the catalog products already in them, else by reference name.
  const groupIdFor = new Map<StoreGroupKey, string | null>();
  for (const group of catalog.groups) {
    const { observedId, memberGroupCount } = matchAppleGroup(catalog, apple, group.key);
    if (memberGroupCount > 1) {
      add({
        status: "blocker",
        target: `group ${group.key}`,
        message: `its products sit in ${memberGroupCount} different Apple groups; Apple can't move a subscription between groups`,
      });
    }
    const observed = apple.groups.find((g) => g.id === observedId);
    groupIdFor.set(group.key, observed?.id ?? null);

    if (!observed) {
      add({
        status: "change",
        target: `group ${group.key}`,
        message: `create subscription group "${group.appleReferenceName}"`,
        action: {
          kind: "apple.group.create",
          groupKey: group.key,
          referenceName: group.appleReferenceName,
        },
      });
    } else if (observed.referenceName !== group.appleReferenceName) {
      add({
        status: "change",
        target: `group ${group.key}`,
        message: `rename reference name "${observed.referenceName}" → "${group.appleReferenceName}"`,
        action: {
          kind: "apple.group.rename",
          groupId: observed.id,
          referenceName: group.appleReferenceName,
        },
      });
    }

    const name = groupDisplayName(group.key);
    for (const locale of catalog.locales) {
      const loc = observed?.localizations.find((l) => l.locale === locale);
      if (loc?.name === name) continue;
      add({
        status: "change",
        target: `group ${group.key}`,
        message: loc
          ? `${locale} display name "${loc.name}" → "${name}"`
          : `add ${locale} display name "${name}"`,
        action: { kind: "apple.groupLocalization.upsert", groupKey: group.key, locale, name },
      });
    }
  }

  for (const product of sold(catalog)) {
    steps.push(
      ...planAppleProduct(catalog, apple, product, byProductId.get(product.id), groupIdFor)
    );
  }

  for (const product of legacy(catalog)) {
    const observed = byProductId.get(product.id);
    if (!observed) {
      add({
        status: "blocker",
        target: product.id,
        message:
          "legacy product is missing from App Store Connect (legacy products are never created)",
      });
    } else if (!APPLE_APPROVED_STATES.has(observed.state)) {
      add({
        status: "info",
        target: product.id,
        message: `legacy product is ${observed.state}${observed.prices.US === null ? "" : ` at ${money(observed.prices.US)}`}: never approved, so it has no subscribers`,
      });
    }
  }

  const known = new Set(catalog.products.map((p) => p.id));
  for (const s of apple.subscriptions) {
    if (!known.has(s.productId)) {
      add({
        status: "extra",
        target: s.productId,
        message: `not in the catalog (${s.state}); left alone`,
      });
    }
  }
  return steps;
}

const WANTED_MARKETS = [...APPLE_PURCHASE_OPTIONS.marketSettings].sort();

function purchaseOptionsMessage(observed: AppleSubscription["purchaseOptions"]): string {
  const wanted = `one seat, ${WANTED_MARKETS.join(" + ")} only`;
  if (!observed) return `set purchase options: ${wanted}`;
  return `purchase options multiseat ${observed.multiSeatStatus}, ${observed.marketSettings.join(" + ") || "no markets"} → ${wanted}`;
}

/**
 * One seat, App Store only (`APPLE_PURCHASE_OPTIONS`). Nothing when Apple
 * doesn't report the options, or they already match; manual once approved,
 * because only the Account Holder can take a market away then.
 */
function purchaseOptionsStep(
  productId: string,
  observed: AppleSubscription
): Omit<Step, "console" | "target"> | null {
  const live = observed.purchaseOptions;
  if (!live) return null;
  const matches =
    live.multiSeatStatus === APPLE_PURCHASE_OPTIONS.multiSeatStatus &&
    live.marketSettings.length === WANTED_MARKETS.length &&
    live.marketSettings.every((m, i) => m === WANTED_MARKETS[i]);
  if (matches) return null;
  if (APPLE_APPROVED_STATES.has(observed.state)) {
    return {
      status: "manual",
      message: `${purchaseOptionsMessage(live)}: approved, so the Account Holder changes it in App Store Connect (the subscription → Purchase Options)`,
    };
  }
  return {
    status: "change",
    message: purchaseOptionsMessage(live),
    action: { kind: "apple.purchaseOptions.set", productId },
  };
}

function planAppleProduct(
  catalog: StoreCatalog,
  apple: ObservedApple,
  product: SoldStoreProduct,
  observed: AppleSubscription | undefined,
  groupIdFor: Map<StoreGroupKey, string | null>
): Step[] {
  const steps: Step[] = [];
  const target = product.id;
  const add = (s: Omit<Step, "console" | "target">) =>
    steps.push({ console: "apple", target, ...s });
  const listing = storeListing(product);

  // Price point check first: it's a catalog fix and doesn't need the product to exist.
  if (apple.priceLadders) {
    for (const market of catalog.markets) {
      const wanted = catalogPrice(product, market);
      const nearest = nearestPricePoints(apple.priceLadders[market], wanted);
      if (nearest.length !== 1 || !samePrice(nearest[0] ?? null, wanted)) {
        add({
          status: "blocker",
          message: `${priced(market, wanted)} is not an App Store price point in ${market}; nearest: ${nearest.map((n) => priced(market, n)).join(" or ")}. Set ${MARKET_PRICE[market].field} to one of them`,
        });
      }
    }
  } else {
    add({
      status: "info",
      message: "no subscription exists yet to read Apple's price points from",
    });
  }

  if (!observed) {
    add({
      status: "change",
      message: `create ${PERIOD_WORD[product.period]} subscription at level ${product.rank}`,
      action: {
        kind: "apple.subscription.create",
        productId: product.id,
        groupKey: product.group,
        referenceName: appleReferenceName(product),
        period: product.period,
        groupLevel: product.rank,
      },
    });
    // Apple takes the purchase options on update only, and defaults to multiseat.
    add({
      status: "change",
      message: purchaseOptionsMessage(null),
      action: { kind: "apple.purchaseOptions.set", productId: product.id },
    });
  } else {
    const purchaseOptions = purchaseOptionsStep(product.id, observed);
    if (purchaseOptions) add(purchaseOptions);
    const expectedGroup = groupIdFor.get(product.group);
    if (expectedGroup && observed.groupId !== expectedGroup) {
      add({ status: "blocker", message: "sits in a different Apple group than its catalog group" });
    }
    const approved = APPLE_APPROVED_STATES.has(observed.state);
    // Apple won't let a product into a review submission while it's Missing
    // Metadata, and the website shows no banner for it ("Prepare for
    // Submission"). Apple names the reason only when the product is added.
    if (observed.state === APPLE_MISSING_METADATA) {
      add({
        status: "manual",
        message:
          "Apple says Missing Metadata, so it can't join a review submission. Once the changes here are applied, `npm run store:review-items` prints Apple's reason",
      });
    }
    if (approved && product.status === "draft") {
      add({
        status: "blocker",
        message: `Apple reports ${observed.state} but the catalog says draft: set status to for_sale`,
      });
    }
    const update: { groupLevel?: number; period?: StorePeriod } = {};
    if (observed.groupLevel !== product.rank) update.groupLevel = product.rank;
    if (observed.period !== product.period) {
      if (approved)
        add({
          status: "blocker",
          message: `period is ${observed.period} and Apple won't change an approved subscription's period`,
        });
      else update.period = product.period;
    }
    if (update.groupLevel !== undefined || update.period !== undefined) {
      add({
        status: "change",
        message: [
          update.groupLevel !== undefined &&
            `level ${observed.groupLevel ?? "unset"} → ${product.rank}`,
          update.period !== undefined && `period ${observed.period ?? "unset"} → ${product.period}`,
        ]
          .filter(Boolean)
          .join(", "),
        action: { kind: "apple.subscription.update", productId: product.id, ...update },
      });
    }
  }

  for (const locale of catalog.locales) {
    const loc = observed?.localizations.find((l) => l.locale === locale);
    if (loc && loc.name === listing.name && loc.description === listing.appleDescription) continue;
    add({
      status: "change",
      message: loc
        ? `${locale} copy "${loc.name}" / "${loc.description ?? ""}" → "${listing.name}" / "${listing.appleDescription}"`
        : `add ${locale} copy "${listing.name}" / "${listing.appleDescription}"`,
      action: {
        kind: "apple.localization.upsert",
        productId: product.id,
        locale,
        name: listing.name,
        description: listing.appleDescription,
      },
    });
  }

  const territories = catalog.markets.map((m) => APPLE_TERRITORY[m]).sort();
  const availability = observed?.availability;
  if (
    !availability ||
    availability.availableInNewTerritories ||
    availability.territories.join(",") !== territories.join(",")
  ) {
    add({
      status: "change",
      message: `sell in ${territories.join(" and ")} only, never in new territories (now ${availability ? `${availability.territories.length} territories${availability.availableInNewTerritories ? " + new ones" : ""}` : "none"})`,
      action: { kind: "apple.availability.set", productId: product.id },
    });
  }

  for (const market of catalog.markets) {
    const live = observed?.prices[market] ?? null;
    const price = priceSteps(product, market, live);
    if (price.blocker) add({ status: "blocker", message: price.blocker });
    if (price.info) add({ status: "info", message: price.info });
    if (price.set) {
      add({
        status: "change",
        message: price.set.message,
        action: {
          kind: "apple.price.set",
          productId: product.id,
          market,
          price: catalogPrice(product, market),
          preserveCurrentPrice: price.set.preserve,
        },
      });
    }
  }

  // Apple reviews a subscription only once every territory has a price, even
  // the ones it isn't sold in. Those get Apple's equivalent of the US price.
  const marketTerritories = new Set(territories);
  const pricedNow = new Set(observed?.pricedTerritories ?? []);
  const unpriced = apple.territories.filter((t) => !marketTerritories.has(t) && !pricedNow.has(t));
  if (unpriced.length > 0) {
    add({
      status: "change",
      message: `price the ${unpriced.length} other territor${unpriced.length === 1 ? "y" : "ies"} at Apple's equivalent of ${priced("US", product.usd)}: Apple won't review it with any unpriced; it's still sold in ${territories.join(" and ")} only`,
      action: { kind: "apple.price.fillTerritories", productId: product.id, usdPrice: product.usd },
    });
  }

  if (!observed?.hasReviewScreenshot) {
    if (product.reviewScreenshot) {
      add({
        status: "change",
        message: `upload review screenshot ${product.reviewScreenshot}`,
        action: {
          kind: "apple.screenshot.upload",
          productId: product.id,
          path: product.reviewScreenshot,
        },
      });
    } else {
      add({
        status: "manual",
        message: "no review screenshot: add one to store-assets/review/ and set reviewScreenshot",
      });
    }
  }
  return steps;
}

// ── Google ──────────────────────────────────────────────────────────────────

function planGoogle(catalog: StoreCatalog, google: ObservedGoogle): Step[] {
  const steps: Step[] = [];
  const byId = new Map(google.subscriptions.map((s) => [s.productId, s]));

  for (const product of sold(catalog)) {
    const target = product.id;
    const add = (s: Omit<Step, "console" | "target">) =>
      steps.push({ console: "google", target, ...s });
    const listing = storeListing(product);
    const listings = catalog.locales.map((languageCode) => ({
      languageCode,
      title: listing.name,
      description: listing.playDescription,
    }));
    const observed = byId.get(product.id);
    const basePlan = observed?.basePlans.find((b) => b.basePlanId === product.playBasePlanId);

    const otherPlans =
      observed?.basePlans.filter((b) => b.basePlanId !== product.playBasePlanId) ?? [];
    if (!basePlan && otherPlans.length > 0) {
      add({
        status: "blocker",
        message: `Play has base plan ${otherPlans.map((b) => `"${b.basePlanId}"`).join(", ")}, not "${product.playBasePlanId}": adopt the existing id in the catalog`,
      });
      continue;
    }
    const expectedPeriod = product.period;
    if (basePlan?.billingPeriod && basePlan.billingPeriod !== expectedPeriod) {
      add({
        status: "blocker",
        message: `base plan bills every ${basePlan.billingPeriod}, catalog says ${expectedPeriod} (immutable on Play)`,
      });
      continue;
    }

    const prices = catalog.markets.map((market) => ({
      market,
      ...priceSteps(product, market, basePlan?.prices[market] ?? null),
    }));
    const blockers = prices.flatMap((p) => (p.blocker ? [p.blocker] : []));
    if (blockers.length > 0) {
      for (const blocker of blockers) add({ status: "blocker", message: blocker });
      continue;
    }
    for (const p of prices) if (p.info) add({ status: "info", message: p.info });
    const priceChanges = prices.flatMap((p) => (p.set ? [p.set.message] : []));

    const regions = [...catalog.markets].sort();
    const regionsDiffer =
      !!basePlan &&
      (basePlan.otherRegionsAvailable || basePlan.availableRegions.join(",") !== regions.join(","));

    const listingsDiffer = catalog.locales.some((locale) => {
      const l = observed?.listings.find((x) => x.languageCode === locale);
      return !l || l.title !== listing.name || l.description !== listing.playDescription;
    });

    if (!observed || !basePlan || listingsDiffer || priceChanges.length > 0 || regionsDiffer) {
      const parts = [
        !observed && "create subscription",
        observed && !basePlan && `add base plan "${product.playBasePlanId}"`,
        listingsDiffer && observed && `listings → "${listing.name}"`,
        !observed && `listings "${listing.name}" (${catalog.locales.join(", ")})`,
        ...priceChanges,
        regionsDiffer &&
          `sell in ${regions.join(" and ")} only (now ${basePlan.availableRegions.length} regions${basePlan.otherRegionsAvailable ? " + new ones" : ""}); other regions closed to new subscribers`,
      ].filter((x): x is string => typeof x === "string");
      add({
        status: "change",
        message: parts.join("; "),
        action: {
          kind: "google.subscription.upsert",
          productId: product.id,
          basePlanId: product.playBasePlanId,
          period: product.period,
          prices: catalogPrices(product),
          setPrice: priceChanges.length > 0,
          listings,
        },
      });
    }

    if (!basePlan || basePlan.state === "DRAFT") {
      add({
        status: "change",
        message: `activate base plan "${product.playBasePlanId}"`,
        action: {
          kind: "google.basePlan.activate",
          productId: product.id,
          basePlanId: product.playBasePlanId,
        },
      });
    } else if (basePlan.state === "INACTIVE") {
      add({
        status: "manual",
        message: `base plan "${basePlan.basePlanId}" was deactivated in the console; reactivate it there if that was a mistake`,
      });
    }
  }

  for (const product of legacy(catalog)) {
    if (!byId.has(product.id)) {
      steps.push({
        console: "google",
        status: "blocker",
        target: product.id,
        message: "legacy product is missing from Play (legacy products are never created)",
      });
    }
  }

  const known = new Set(catalog.products.map((p) => p.id));
  for (const s of google.subscriptions) {
    if (!known.has(s.productId)) {
      steps.push({
        console: "google",
        status: "extra",
        target: s.productId,
        message: "not in the catalog; left alone",
      });
    }
  }
  return steps;
}

// ── RevenueCat ──────────────────────────────────────────────────────────────

/** RevenueCat's store identifier for a product on an app: Play subscriptions are `productId:basePlanId`. */
export function rcStoreIdentifier(
  product: StoreProduct,
  app: RcApp,
  basePlanIds: Map<string, string>
): string | null {
  if (app.type === "app_store") return product.id;
  if (app.type === "play_store") {
    const basePlan =
      product.status === "legacy" ? basePlanIds.get(product.id) : product.playBasePlanId;
    return basePlan ? `${product.id}:${basePlan}` : null;
  }
  return null;
}

/**
 * RevenueCat display names must be unique per app (and per project for
 * entitlements and offerings), including retired drafts. People never see
 * them — the app shows the store's own names — so each is its id.
 */
function rcDisplayName(id: string): string {
  return id;
}

function planRevenueCat(
  catalog: StoreCatalog,
  rc: ObservedRevenueCat,
  google: ObservedGoogle | undefined
): Step[] {
  const steps: Step[] = [];
  const add = (s: Omit<Step, "console">) => steps.push({ console: "revenuecat", ...s });

  const storeApps = rc.apps.filter(
    (a) => (a.type === "app_store" || a.type === "play_store") && a.storeId === catalog.appBundleId
  );
  for (const type of ["app_store", "play_store"] as const) {
    const app = storeApps.find((a) => a.type === type);
    if (!app) {
      add({
        status: "manual",
        target: type,
        message: `no ${type === "app_store" ? "App Store" : "Play Store"} app for ${catalog.appBundleId} in RevenueCat: add it with its store credentials (runbook); its products are skipped until then`,
      });
    } else if (app.credentialsConfigured === false) {
      add({
        status: "manual",
        target: type,
        message:
          type === "app_store"
            ? "RevenueCat is missing the In-App Purchase key or the App Store Connect API key: add both in the app's settings (runbook)"
            : "RevenueCat is missing the Play service-account JSON: add it in the app's settings (runbook)",
      });
    }
  }

  // Legacy Play products keep whatever base plan Play has.
  const legacyBasePlans = new Map<string, string>();
  for (const s of google?.subscriptions ?? []) {
    const first = s.basePlans[0];
    if (first) legacyBasePlans.set(s.productId, first.basePlanId);
  }

  const productIdFor = (ref: RcProductRef) =>
    rc.products.find((p) => p.appId === ref.appId && p.storeIdentifier === ref.storeIdentifier)
      ?.id ?? null;

  // Every (product × store app) the catalog expects, with its RevenueCat id when it exists.
  const refs = catalog.products.flatMap((product) =>
    storeApps.flatMap((app) => {
      const storeIdentifier = rcStoreIdentifier(product, app, legacyBasePlans);
      return storeIdentifier ? [{ product, app, ref: { appId: app.id, storeIdentifier } }] : [];
    })
  );

  for (const { product, app, ref } of refs) {
    if (productIdFor(ref)) continue;
    if (product.status === "legacy") continue; // never created; Apple/Play report it missing
    add({
      status: "change",
      target: product.id,
      message: `create ${app.type} product "${ref.storeIdentifier}"`,
      action: {
        kind: "rc.product.create",
        appId: app.id,
        storeIdentifier: ref.storeIdentifier,
        displayName: rcDisplayName(product.id),
      },
    });
  }

  // Entitlements.
  for (const group of catalog.groups) {
    const lookupKey = group.entitlement;
    const observed = rc.entitlements.find((e) => e.lookupKey === lookupKey);
    if (!observed) {
      add({
        status: "change",
        target: `entitlement ${lookupKey}`,
        message: `create entitlement "${lookupKey}"`,
        action: {
          kind: "rc.entitlement.create",
          lookupKey,
          displayName: rcDisplayName(lookupKey),
        },
      });
    }
    const wanted = refs.filter((r) => r.product.group === group.key);
    const missing = wanted.filter((r) => {
      const id = productIdFor(r.ref);
      if (r.product.status === "legacy" && !id) return false;
      return !id || !observed?.productIds.includes(id);
    });
    if (missing.length > 0) {
      add({
        status: "change",
        target: `entitlement ${lookupKey}`,
        message: `attach ${missing.map((r) => r.ref.storeIdentifier).join(", ")}`,
        action: {
          kind: "rc.entitlement.attach",
          lookupKey,
          storeIdentifiers: missing.map((r) => r.ref),
        },
      });
    }
    const wantedIds = new Set(wanted.map((r) => productIdFor(r.ref)).filter(Boolean));
    for (const id of observed?.productIds ?? []) {
      if (!wantedIds.has(id)) {
        const p = rc.products.find((x) => x.id === id);
        add({
          status: "extra",
          target: `entitlement ${lookupKey}`,
          message: `"${p?.storeIdentifier ?? id}" attached but not in the catalog; left alone`,
        });
      }
    }
  }

  // Offerings and packages.
  for (const offering of catalog.offerings) {
    const observed = rc.offerings.find((o) => o.lookupKey === offering.id);
    if (!observed) {
      add({
        status: "change",
        target: `offering ${offering.id}`,
        message: `create offering "${offering.id}"`,
        action: {
          kind: "rc.offering.create",
          lookupKey: offering.id,
          displayName: rcDisplayName(offering.id),
        },
      });
    }
    if (offering.current && !observed?.isCurrent) {
      add({
        status: "change",
        target: `offering ${offering.id}`,
        message: "mark as the current offering",
        action: { kind: "rc.offering.makeCurrent", lookupKey: offering.id },
      });
    }

    offering.packages.forEach((pkg, index) => {
      const product = catalog.products.find((p) => p.id === pkg.product);
      if (!product || product.status === "legacy") return; // the schema rejects both
      const observedPkg = observed?.packages.find((p) => p.lookupKey === pkg.key);
      const target = `offering ${offering.id} / ${pkg.key}`;
      if (!observedPkg) {
        add({
          status: "change",
          target,
          message: `create package "${pkg.key}"`,
          action: {
            kind: "rc.package.create",
            offering: offering.id,
            lookupKey: pkg.key,
            displayName: rcDisplayName(product.id),
            position: index + 1,
          },
        });
      }
      for (const { app, ref } of refs.filter((r) => r.product.id === product.id)) {
        const id = productIdFor(ref);
        if (id && observedPkg?.productIds.includes(id)) continue;
        const sameApp = (observedPkg?.productIds ?? []).filter(
          (pid) => rc.products.find((p) => p.id === pid)?.appId === app.id
        );
        const replacing = sameApp.map(
          (pid) => rc.products.find((p) => p.id === pid)?.storeIdentifier ?? pid
        );
        add({
          status: "change",
          target,
          message: replacing.length
            ? `sell "${ref.storeIdentifier}" on ${app.type} instead of ${replacing.map((r) => `"${r}"`).join(", ")} (the old product stays in the project and its entitlement)`
            : `attach "${ref.storeIdentifier}" (${app.type})`,
          action: {
            kind: "rc.package.attach",
            offering: offering.id,
            lookupKey: pkg.key,
            product: ref,
            replaces: sameApp,
          },
        });
      }
    });

    for (const p of observed?.packages ?? []) {
      if (!offering.packages.some((x) => x.key === p.lookupKey)) {
        add({
          status: "extra",
          target: `offering ${offering.id}`,
          message: `package "${p.lookupKey}" not in the catalog; left alone`,
        });
      }
    }
  }

  for (const o of rc.offerings) {
    if (!catalog.offerings.some((x) => x.id === o.lookupKey)) {
      add({
        status: "extra",
        target: `offering ${o.lookupKey}`,
        message: "not in the catalog; left alone",
      });
    }
  }

  steps.push(...planWebhook(rc));
  return steps;
}

const WEBHOOK_PATH = new URL(RC_WEBHOOK_URL).pathname;

/** A URL without credentials, query or fragment: the plan lands in a PR comment. */
function originAndPath(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

/**
 * The webhook must post to production and carry every event: both environments
 * (App Review, TestFlight and Play test purchases are sandbox), every type, every
 * app. Its Authorization header is never read or written here: RevenueCat never
 * returns it, and setting it is `npm run store:secrets`'s job.
 */
function planWebhook(rc: ObservedRevenueCat): Step[] {
  const target = "webhook";
  const exact = rc.webhooks.filter((w) => w.url === RC_WEBHOOK_URL);
  const samePath = rc.webhooks.filter((w) => {
    try {
      return new URL(w.url).pathname === WEBHOOK_PATH;
    } catch {
      return false;
    }
  });
  // Only an unambiguous match is ever changed: the one webhook to our URL, or failing
  // that, the one webhook to our route on another host.
  const candidates = exact.length > 0 ? exact : samePath;
  const [webhook, ...others] = candidates;
  if (!webhook) {
    return [
      {
        console: "revenuecat",
        status: "manual",
        target,
        message: `no webhook to ${RC_WEBHOOK_URL}: create it in Integrations → Webhooks, then run npm run store:secrets (runbook)`,
      },
    ];
  }
  if (others.length > 0) {
    return [
      {
        console: "revenuecat",
        status: "manual",
        target,
        message: `${candidates.length} webhooks post to ${WEBHOOK_PATH}: every event would arrive more than once. Keep one in Integrations → Webhooks`,
      },
    ];
  }

  const drift = [
    webhook.url !== RC_WEBHOOK_URL && `url ${originAndPath(webhook.url)} → ${RC_WEBHOOK_URL}`,
    webhook.environment !== null && `environment ${webhook.environment} → both`,
    webhook.eventTypes !== null && `event types ${webhook.eventTypes.join(", ")} → all`,
    webhook.appId !== null && `app ${webhook.appId} → all apps`,
  ].filter((x): x is string => typeof x === "string");
  if (drift.length === 0) return [];
  return [
    {
      console: "revenuecat",
      status: "change",
      target,
      message: drift.join("; "),
      action: { kind: "rc.webhook.update", webhookId: webhook.id, url: RC_WEBHOOK_URL },
    },
  ];
}

// ── Entry ───────────────────────────────────────────────────────────────────

export function plan(catalog: StoreCatalog, observed: Observed): Step[] {
  const steps: Step[] = [];
  if (observed.apple) steps.push(...planApple(catalog, observed.apple));
  if (observed.google) steps.push(...planGoogle(catalog, observed.google));
  if (observed.revenuecat)
    steps.push(...planRevenueCat(catalog, observed.revenuecat, observed.google));
  return steps;
}

/** Drift = anything to change or fix. `manual`, `extra` and `info` don't fail the check. */
export function hasDrift(steps: readonly Step[]): boolean {
  return steps.some((s) => s.status === "change" || s.status === "blocker");
}

/**
 * A console the run was told to read (`--require`) has no credentials. A
 * blocker, because a run that skipped it would otherwise pass looking like a
 * check that happened.
 */
export function missingRequiredCredentials(console: ConsoleKey, names: readonly string[]): Step {
  return {
    console,
    status: "blocker",
    target: "read",
    message: `no credentials (${names.join(", ")}), and this run requires ${console} (--require). Provision the key: docs/runbooks/app-store-launch-setup.md steps 4–6`,
  };
}

export function hasBlockers(steps: readonly Step[], only?: ConsoleKey): boolean {
  return steps.some((s) => s.status === "blocker" && (!only || s.console === only));
}
