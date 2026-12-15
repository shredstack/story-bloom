import { describe, expect, it } from "vitest";
import {
  STORE_CATALOG,
  type SoldStoreProduct,
  type StoreCatalog,
} from "../../../lib/billing/store-catalog";
import { groupDisplayName, storeListing } from "../../../lib/billing/store-listing";
import {
  RC_WEBHOOK_URL,
  type Observed,
  type ObservedApple,
  type ObservedGoogle,
  type ObservedRevenueCat,
  type Step,
} from "../model";
import { hasBlockers, hasDrift, nearestPricePoints, plan, priceDecision } from "../plan";

const US_LADDER = [0.99, 1.99, 2.99, 7.99, 8.99, 9.99, 19.99, 59.99, 64.99, 69.99, 74.99, 99.99];
const LADDERS = { US: US_LADDER };
const MARKET_TERRITORIES = ["USA"];
/** Apple's territories in the fixtures: the market and two it's never sold in. */
const ALL_TERRITORIES = ["GBR", "JPN", "USA"];
const MONTHLY = "storybloom_premium_monthly";
const ANNUAL = "storybloom_premium_annual";

function catalog(edit?: (c: StoreCatalog) => void): StoreCatalog {
  const c = structuredClone(STORE_CATALOG) as StoreCatalog;
  edit?.(c);
  return c;
}

function soldOf(c: StoreCatalog): SoldStoreProduct[] {
  return c.products.filter((p): p is SoldStoreProduct => p.status !== "legacy");
}

function product(c: StoreCatalog, id: string): SoldStoreProduct {
  const p = soldOf(c).find((x) => x.id === id);
  if (!p) throw new Error(id);
  return p;
}

/** Consoles exactly as the catalog describes them. */
function inSync(c: StoreCatalog): Required<Observed> {
  const groupId = (key: string) => `grp-${key}`;
  const apple: ObservedApple = {
    appId: "app1",
    priceLadders: LADDERS,
    territories: ALL_TERRITORIES,
    groups: c.groups.map((g) => ({
      id: groupId(g.key),
      referenceName: g.appleReferenceName,
      localizations: c.locales.map((locale) => ({
        id: `gl-${g.key}-${locale}`,
        locale,
        name: groupDisplayName(g.key),
        description: null,
        customAppName: null,
      })),
    })),
    subscriptions: c.products.map((p) => ({
      id: `sub-${p.id}`,
      productId: p.id,
      groupId: groupId(p.group),
      referenceName: p.id,
      period: p.status === "legacy" ? "P1M" : p.period,
      groupLevel: p.status === "legacy" ? 1 : p.rank,
      state: p.status === "for_sale" || p.status === "legacy" ? "APPROVED" : "READY_TO_SUBMIT",
      purchaseOptions: { multiSeatStatus: "DISABLED", marketSettings: ["APP_STORE"] },
      version: { id: `v-${p.id}`, state: "PREPARE_FOR_SUBMISSION" },
      localizations:
        p.status === "legacy"
          ? []
          : c.locales.map((locale) => ({
              id: `l-${p.id}-${locale}`,
              locale,
              name: storeListing(p).name,
              description: storeListing(p).appleDescription,
            })),
      prices: p.status === "legacy" ? { US: 4.99 } : { US: p.usd },
      pricedTerritories: ALL_TERRITORIES,
      availability: {
        id: `av-${p.id}`,
        territories: MARKET_TERRITORIES,
        availableInNewTerritories: false,
      },
      hasReviewScreenshot: true,
    })),
  };
  const google: ObservedGoogle = {
    subscriptions: c.products.map((p) => ({
      productId: p.id,
      listings:
        p.status === "legacy"
          ? []
          : c.locales.map((languageCode) => ({
              languageCode,
              title: storeListing(p).name,
              description: storeListing(p).playDescription,
            })),
      basePlans: [
        {
          basePlanId: p.status === "legacy" ? "legacy" : p.playBasePlanId,
          state: "ACTIVE",
          billingPeriod: p.status === "legacy" ? "P1M" : p.period,
          prices: p.status === "legacy" ? { US: 4.99 } : { US: p.usd },
          availableRegions: ["US"],
          otherRegionsAvailable: false,
        },
      ],
    })),
  };
  const apps = [
    { id: "ios", type: "app_store", storeId: c.appBundleId, credentialsConfigured: true },
    { id: "and", type: "play_store", storeId: c.appBundleId, credentialsConfigured: true },
  ];
  const rcId = (appId: string, pid: string) => `rc-${appId}-${pid}`;
  const storeIdentifier = (appId: string, p: (typeof c.products)[number]) =>
    appId === "ios" ? p.id : `${p.id}:${p.status === "legacy" ? "legacy" : p.playBasePlanId}`;
  const revenuecat: ObservedRevenueCat = {
    apps,
    products: c.products.flatMap((p) =>
      apps.map((a) => ({
        id: rcId(a.id, p.id),
        appId: a.id,
        storeIdentifier: storeIdentifier(a.id, p),
        state: "active",
      }))
    ),
    entitlements: c.groups.map((g) => ({
      id: `ent-${g.entitlement}`,
      lookupKey: g.entitlement,
      productIds: c.products
        .filter((p) => p.group === g.key)
        .flatMap((p) => apps.map((a) => rcId(a.id, p.id))),
    })),
    offerings: c.offerings.map((o) => ({
      id: `ofr-${o.id}`,
      lookupKey: o.id,
      isCurrent: o.current,
      packages: o.packages.map((pk) => ({
        id: `pkg-${o.id}-${pk.key}`,
        lookupKey: pk.key,
        productIds: apps.map((a) => rcId(a.id, pk.product)),
      })),
    })),
    webhooks: [
      {
        id: "wh1",
        url: RC_WEBHOOK_URL,
        environment: null,
        eventTypes: null,
        appId: null,
      },
    ],
  };
  return { apple, google, revenuecat };
}

const of = (steps: Step[], status: Step["status"]) => steps.filter((s) => s.status === status);
const find = (steps: Step[], target: string, status: Step["status"]) =>
  steps.filter((s) => s.target === target && s.status === status);

describe("nearestPricePoints", () => {
  it("returns the exact point when the price is one", () => {
    expect(nearestPricePoints(US_LADDER, 69.99)).toEqual([69.99]);
  });
  it("names the points either side otherwise", () => {
    expect(nearestPricePoints(US_LADDER, 67)).toEqual([64.99, 69.99]);
    expect(nearestPricePoints(US_LADDER, 5000)).toEqual([99.99]);
  });
});

describe("priceDecision", () => {
  const draft = product(catalog(), MONTHLY);
  const forSale = (from?: { usd: number }): SoldStoreProduct => ({
    ...draft,
    status: "for_sale",
    ...(from ? { priceChange: { from } } : {}),
  });

  it("sets an unpriced product", () => {
    expect(priceDecision(draft, "US", null)).toEqual({ set: true, preserve: false });
  });
  it("changes a draft price freely", () => {
    expect(priceDecision(draft, "US", 8.99)).toEqual({ set: true, preserve: false });
  });
  it("blocks a for_sale change without an acknowledgement", () => {
    expect(priceDecision(forSale(), "US", 7.99)).toMatchObject({
      blocker: expect.stringContaining("priceChange: { from: { usd } }"),
    });
  });
  it("blocks a stale acknowledgement", () => {
    expect(priceDecision(forSale({ usd: 7.99 }), "US", 8.99)).toMatchObject({
      blocker: expect.stringMatching(/stale/),
    });
    expect(priceDecision(forSale({ usd: 7.99 }), "US", 8.99)).toMatchObject({
      blocker: expect.stringContaining("live US price is 8.99 USD"),
    });
  });
  it("applies an acknowledged change and keeps existing subscribers' price", () => {
    expect(priceDecision(forSale({ usd: 7.99 }), "US", 7.99)).toEqual({
      set: true,
      preserve: true,
    });
  });
  it("asks for the acknowledgement to be removed once applied", () => {
    expect(priceDecision(forSale({ usd: 7.99 }), "US", 9.99)).toMatchObject({
      set: false,
      info: expect.stringContaining("remove"),
    });
  });
});

describe("plan", () => {
  it("is empty of changes and blockers when the consoles match the catalog", () => {
    const c = catalog();
    const steps = plan(c, inSync(c));
    expect(of(steps, "change")).toEqual([]);
    expect(of(steps, "blocker")).toEqual([]);
    expect(hasDrift(steps)).toBe(false);
  });

  it("creates everything on empty consoles, and never touches a legacy product", () => {
    const c = catalog((x) =>
      x.products.push({ id: "pro_monthly", group: "premium", status: "legacy" })
    );
    const empty: Observed = {
      apple: {
        appId: "app1",
        priceLadders: LADDERS,
        territories: ALL_TERRITORIES,
        groups: [],
        subscriptions: [],
      },
      google: { subscriptions: [] },
      revenuecat: { ...inSync(c).revenuecat, products: [], entitlements: [], offerings: [] },
    };
    const steps = plan(c, empty);
    const legacyIds = new Set(c.products.filter((p) => p.status === "legacy").map((p) => p.id));
    for (const s of of(steps, "change")) expect(legacyIds.has(s.target)).toBe(false);
    for (const id of legacyIds) expect(find(steps, id, "blocker").length).toBeGreaterThan(0);
    expect(steps.some((s) => s.action?.kind === "apple.subscription.create")).toBe(true);
    expect(steps.some((s) => s.action?.kind === "rc.offering.create")).toBe(true);
  });

  it("never plans a delete, archive or deactivate", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.apple.subscriptions.push({
      ...(observed.apple.subscriptions[0] as ObservedApple["subscriptions"][number]),
      productId: "old_thing",
    });
    observed.google.subscriptions.push({ productId: "old_thing", listings: [], basePlans: [] });
    observed.revenuecat.offerings.push({
      id: "x",
      lookupKey: "spring_sale",
      isCurrent: false,
      packages: [],
    });
    const steps = plan(c, observed);
    expect(steps.filter((s) => s.status === "extra").map((s) => s.target)).toEqual(
      expect.arrayContaining(["old_thing", "offering spring_sale"])
    );
    const kinds = steps.flatMap((s) => (s.action ? [s.action.kind] : []));
    expect(kinds.filter((k) => /delete|archive|deactivate|remove/i.test(k))).toEqual([]);
  });

  it("blocks a catalog price that isn't an App Store price point, naming the nearest", () => {
    const c = catalog((x) => {
      product(x, ANNUAL).usd = 67;
    });
    const blockers = find(plan(c, inSync(catalog())), ANNUAL, "blocker");
    expect(blockers.map((s) => s.message).join()).toContain("nearest: 64.99 USD or 69.99 USD");
  });

  it("changes a draft price in both stores", () => {
    const c = catalog((x) => {
      product(x, MONTHLY).usd = 7.99;
    });
    const steps = plan(c, inSync(catalog()));
    expect(
      steps.find((s) => s.action?.kind === "apple.price.set" && s.target === MONTHLY)
        ?.action
    ).toMatchObject({ market: "US", price: 7.99, preserveCurrentPrice: false });
    expect(
      steps.find(
        (s) => s.action?.kind === "google.subscription.upsert" && s.target === MONTHLY
      )?.action
    ).toMatchObject({ setPrice: true, prices: { usd: 7.99 } });
  });

  it("blocks an unacknowledged for_sale price change", () => {
    const c = catalog((x) => {
      const p = product(x, MONTHLY);
      p.status = "for_sale";
      p.usd = 8.99;
    });
    const observed = inSync(
      catalog((x) => {
        product(x, MONTHLY).status = "for_sale";
      })
    );
    expect(hasBlockers(plan(c, observed), "apple")).toBe(true);
    expect(hasBlockers(plan(c, observed), "google")).toBe(true);
  });

  it("blocks a draft product Apple reports as approved", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.apple.subscriptions.find((s) => s.productId === ANNUAL);
    if (sub) sub.state = "APPROVED";
    expect(find(plan(c, observed), ANNUAL, "blocker")[0]?.message).toContain(
      "set status to for_sale"
    );
  });

  it("fixes a wrong group level and stale copy", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.apple.subscriptions.find(
      (s) => s.productId === MONTHLY
    );
    if (sub) {
      sub.groupLevel = 3;
      const first = sub.localizations[0];
      if (first) first.description = "Old copy for the plan.";
    }
    const kinds = plan(c, observed)
      .filter((s) => s.target === MONTHLY)
      .map((s) => s.action?.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(["apple.subscription.update", "apple.localization.upsert"])
    );
  });

  it("sells one seat on the App Store only, never Apple's multiseat default", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.apple.subscriptions.find((s) => s.productId === ANNUAL);
    if (sub) {
      sub.purchaseOptions = {
        multiSeatStatus: "ENABLED",
        marketSettings: ["APPLE_BUSINESS", "APPLE_SCHOOL", "APP_STORE"],
      };
    }
    const steps = plan(c, observed).filter((s) => s.target === ANNUAL);
    expect(steps.map((s) => s.action?.kind)).toContain("apple.purchaseOptions.set");
    expect(hasDrift(plan(c, observed))).toBe(true);
  });

  it("leaves an approved subscription's markets to the Account Holder", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.apple.subscriptions.find((s) => s.productId === ANNUAL);
    if (!sub) throw new Error("fixture has no annual product");
    sub.state = "APPROVED";
    sub.purchaseOptions = { multiSeatStatus: "ENABLED", marketSettings: ["APP_STORE"] };
    const steps = plan(c, observed).filter((s) => s.target === sub.productId);
    expect(steps.some((s) => s.action?.kind === "apple.purchaseOptions.set")).toBe(false);
    expect(steps.find((s) => s.status === "manual")?.message).toContain("Account Holder");
  });

  it("sets the purchase options right after creating a subscription", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.apple.subscriptions = observed.apple.subscriptions.filter(
      (s) => s.productId !== MONTHLY
    );
    const kinds = plan(c, observed)
      .filter((s) => s.target === MONTHLY && s.action)
      .map((s) => s.action?.kind);
    expect(kinds.indexOf("apple.subscription.create")).toBeGreaterThanOrEqual(0);
    expect(kinds.indexOf("apple.purchaseOptions.set")).toBe(
      kinds.indexOf("apple.subscription.create") + 1
    );
  });

  it("says nothing about purchase options Apple doesn't report", () => {
    const c = catalog();
    const observed = inSync(c);
    for (const s of observed.apple.subscriptions) s.purchaseOptions = null;
    expect(plan(c, observed).some((s) => s.action?.kind === "apple.purchaseOptions.set")).toBe(
      false
    );
  });

  it("sets a missing US price and limits Apple to the US", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.apple.subscriptions.find((s) => s.productId === MONTHLY);
    if (sub) {
      sub.prices.US = null;
      sub.availability = {
        id: "av",
        territories: ["GBR", "USA"],
        availableInNewTerritories: true,
      };
    }
    const kinds = plan(c, observed)
      .filter((s) => s.target === MONTHLY)
      .map((s) => s.action?.kind);
    expect(kinds).toEqual(expect.arrayContaining(["apple.price.set", "apple.availability.set"]));
  });

  it("limits Play to the US, and never opens new regions", () => {
    const c = catalog();
    const observed = inSync(c);
    const bp = observed.google.subscriptions[0]?.basePlans[0];
    if (bp) {
      bp.availableRegions = ["DE", "US"];
      bp.otherRegionsAvailable = true;
    }
    const step = plan(c, observed).find((s) => s.action?.kind === "google.subscription.upsert");
    expect(step?.message).toContain("sell in US only");
    expect(step?.action).toMatchObject({ setPrice: false });
  });

  it("names a product Apple holds in Missing Metadata even when every field matches", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub1 = observed.apple.subscriptions.find((s) => s.productId === MONTHLY);
    if (sub1) sub1.state = "MISSING_METADATA";
    const steps = plan(c, observed);
    expect(find(steps, MONTHLY, "manual")[0]?.message).toContain(
      "npm run store:review-items"
    );
    expect(find(steps, ANNUAL, "manual")).toEqual([]);
    expect(steps.filter((s) => s.status === "change" || s.status === "blocker")).toEqual([]);
  });

  it("prices every unpriced territory outside the markets once, at the US equivalent", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub1 = observed.apple.subscriptions.find((s) => s.productId === MONTHLY);
    if (sub1) sub1.pricedTerritories = ["USA"];
    const steps = plan(c, observed).filter((s) => s.action?.kind === "apple.price.fillTerritories");
    expect(steps).toHaveLength(1);
    expect(steps[0]?.target).toBe(MONTHLY);
    expect(steps[0]?.message).toContain("2 other territories");
    expect(steps[0]?.action).toEqual({
      kind: "apple.price.fillTerritories",
      productId: MONTHLY,
      usdPrice: product(c, MONTHLY).usd,
    });
  });

  it("fills other territories for a new product, but leaves the markets to the catalog prices", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.apple.subscriptions = observed.apple.subscriptions.filter(
      (s) => s.productId !== ANNUAL
    );
    const kinds = plan(c, observed)
      .filter((s) => s.target === ANNUAL)
      .map((s) => s.action?.kind);
    // Market prices first, then the fill reads the US price point they set.
    expect(kinds.indexOf("apple.price.set")).toBeLessThan(
      kinds.indexOf("apple.price.fillTerritories")
    );
  });

  it("doesn't re-price a territory that only lacks the markets", () => {
    const c = catalog();
    const observed = inSync(c);
    for (const s of observed.apple.subscriptions) s.pricedTerritories = ["GBR", "JPN"];
    const fills = plan(c, observed).filter((s) => s.action?.kind === "apple.price.fillTerritories");
    expect(fills).toEqual([]);
  });

  it("asks for a review screenshot it can't upload", () => {
    const c = catalog((c) => {
      for (const p of soldOf(c)) p.reviewScreenshot = null;
    });
    const observed = inSync(c);
    for (const s of observed.apple.subscriptions) s.hasReviewScreenshot = false;
    expect(find(plan(c, observed), MONTHLY, "manual")[0]?.message).toContain(
      "review screenshot"
    );
  });

  it("uploads the catalog's review screenshot when Apple has none", () => {
    const c = catalog((x) => {
      for (const p of soldOf(x)) p.reviewScreenshot = "store-assets/review/storybloom-premium.png";
    });
    const observed = inSync(c);
    for (const s of observed.apple.subscriptions) s.hasReviewScreenshot = false;
    expect(find(plan(c, observed), MONTHLY, "change")[0]?.message).toBe(
      "upload review screenshot store-assets/review/storybloom-premium.png"
    );
  });

  it("adopts Play's base plan ids rather than adding a second one", () => {
    const c = catalog();
    const observed = inSync(c);
    const sub = observed.google.subscriptions.find((s) => s.productId === MONTHLY);
    const bp = sub?.basePlans[0];
    if (bp) bp.basePlanId = "monthly-autorenew";
    expect(find(plan(c, observed), MONTHLY, "blocker")[0]?.message).toContain(
      "adopt the existing id"
    );
  });

  it("activates a draft base plan, and leaves a deactivated one to a person", () => {
    const c = catalog();
    const observed = inSync(c);
    const [a, b] = observed.google.subscriptions;
    if (a?.basePlans[0]) a.basePlans[0].state = "DRAFT";
    if (b?.basePlans[0]) b.basePlans[0].state = "INACTIVE";
    const steps = plan(c, observed);
    expect(
      steps.some((s) => s.target === a?.productId && s.action?.kind === "google.basePlan.activate")
    ).toBe(true);
    expect(find(steps, b?.productId ?? "", "manual").length).toBe(1);
  });

  it("re-points a package from an old product without detaching it from its entitlement", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.revenuecat.products.push({
      id: "rc-ios-pro_monthly",
      appId: "ios",
      storeIdentifier: "pro_monthly",
      state: "active",
    });
    const pkg = observed.revenuecat.offerings[0]?.packages.find(
      (p) => p.lookupKey === "$rc_monthly"
    );
    if (pkg) pkg.productIds = ["rc-ios-pro_monthly", `rc-and-${MONTHLY}`];
    const steps = plan(c, observed);
    const attach = steps.find((s) => s.action?.kind === "rc.package.attach");
    expect(attach?.action).toMatchObject({
      product: { appId: "ios", storeIdentifier: MONTHLY },
      replaces: ["rc-ios-pro_monthly"],
    });
    expect(steps.filter((s) => s.action?.kind === "rc.entitlement.attach")).toEqual([]);
  });

  it("makes storybloom_premium the current offering", () => {
    const c = catalog();
    const observed = inSync(c);
    for (const o of observed.revenuecat.offerings) o.isCurrent = false;
    expect(plan(c, observed).some((s) => s.action?.kind === "rc.offering.makeCurrent")).toBe(true);
  });

  it("reports a missing Play app and webhook as manual steps", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.revenuecat.apps = observed.revenuecat.apps.filter((a) => a.type === "app_store");
    observed.revenuecat.webhooks = [];
    const steps = plan(c, observed);
    expect(find(steps, "play_store", "manual").length).toBe(1);
    expect(find(steps, "webhook", "manual").length).toBe(1);
  });

  it("reports an app without its store credentials as manual", () => {
    const c = catalog();
    const observed = inSync(c);
    for (const app of observed.revenuecat.apps) app.credentialsConfigured = false;
    const steps = plan(c, observed);
    expect(find(steps, "app_store", "manual").length).toBe(1);
    expect(find(steps, "play_store", "manual").length).toBe(1);
    expect(hasDrift(steps)).toBe(false);
  });

  it("leaves a webhook that sends every event to production alone", () => {
    const c = catalog();
    expect(plan(c, inSync(c)).filter((s) => s.target === "webhook")).toEqual([]);
  });

  it("fixes a webhook scoped to one environment, event type or app, without its header", () => {
    const c = catalog();
    const observed = inSync(c);
    const [webhook] = observed.revenuecat.webhooks;
    if (!webhook) throw new Error("fixture");
    Object.assign(webhook, {
      environment: "production",
      eventTypes: ["INITIAL_PURCHASE"],
      appId: "ios",
    });
    const [step, ...rest] = find(plan(c, observed), "webhook", "change");
    expect(rest).toEqual([]);
    expect(step?.message).toContain("environment production → both");
    expect(step?.message).toContain("event types INITIAL_PURCHASE → all");
    expect(step?.message).toContain("app ios → all apps");
    expect(step?.action).toEqual({
      kind: "rc.webhook.update",
      webhookId: "wh1",
      url: RC_WEBHOOK_URL,
    });
  });

  it("points the one webhook to our route at production's host", () => {
    const c = catalog();
    const observed = inSync(c);
    observed.revenuecat.webhooks = [
      {
        id: "wh2",
        url: "https://old.example.com/api/revenuecat/webhook",
        environment: null,
        eventTypes: null,
        appId: null,
      },
      {
        id: "wh3",
        url: "https://other.example.com/hook",
        environment: null,
        eventTypes: null,
        appId: null,
      },
    ];
    const [step] = find(plan(c, observed), "webhook", "change");
    expect(step?.action).toMatchObject({ kind: "rc.webhook.update", webhookId: "wh2" });
  });

  it("changes nothing when more than one webhook posts to our route", () => {
    const c = catalog();
    const observed = inSync(c);
    const [webhook] = observed.revenuecat.webhooks;
    if (!webhook) throw new Error("fixture");
    observed.revenuecat.webhooks.push({ ...webhook, id: "wh-dup", environment: "sandbox" });
    const steps = plan(c, observed).filter((s) => s.target === "webhook");
    expect(steps.map((s) => s.status)).toEqual(["manual"]);
  });

  it("posts to StoryBloom's production webhook route", () => {
    expect(RC_WEBHOOK_URL).toBe("https://story-bloom.shredstack.net/api/revenuecat/webhook");
  });

  it("plans the shipped draft catalog onto fresh consoles: no blockers, US prices, screenshots manual", () => {
    const c = catalog();
    const fresh: Observed = {
      apple: { appId: "app1", priceLadders: LADDERS, territories: ALL_TERRITORIES, groups: [], subscriptions: [] },
      google: { subscriptions: [] },
      revenuecat: { ...inSync(c).revenuecat, products: [], entitlements: [], offerings: [] },
    };
    const steps = plan(c, fresh);
    expect(of(steps, "blocker")).toEqual([]);
    const prices = steps.flatMap((s) =>
      s.action?.kind === "apple.price.set" ? [`${s.target}:${s.action.market}:${s.action.price}`] : []
    );
    expect(prices.sort()).toEqual([`${ANNUAL}:US:69.99`, `${MONTHLY}:US:9.99`]);
    expect(
      steps.filter((s) => s.action?.kind === "google.subscription.upsert").map((s) => s.action)
    ).toEqual([
      expect.objectContaining({ productId: MONTHLY, prices: { usd: 9.99 } }),
      expect.objectContaining({ productId: ANNUAL, prices: { usd: 69.99 } }),
    ]);
    expect(steps.map((s) => s.target)).toEqual(
      expect.arrayContaining(["entitlement storybloom_premium", "offering storybloom_premium"])
    );
    expect(of(steps, "manual").map((s) => s.message)).toEqual([
      expect.stringContaining("no review screenshot"),
      expect.stringContaining("no review screenshot"),
    ]);
  });

  it("plans only the consoles it read", () => {
    const c = catalog();
    const { google } = inSync(c);
    expect(plan(c, { google }).every((s) => s.console === "google")).toBe(true);
  });
});
