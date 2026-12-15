/**
 * Google Play adapter (Android Publisher API v3, `monetization.subscriptions`).
 * Reads subscriptions, listings and base plans into `ObservedGoogle`, and
 * writes them. Prices are set exactly, per market (each market in its own currency; the US only today);
 * every other region is closed to new subscribers, never deleted.
 */
import { z } from "zod";
import {
  MARKET_PRICE,
  STORE_MARKETS,
  marketPrice,
  type MarketPrices,
  type StoreMarket,
} from "../../lib/billing/store-catalog";
import { HttpError, requestJson } from "./http";
import type { Action, LivePrices, ObservedGoogle, PlaySubscription } from "./model";

export const PLAY_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

export type TokenSource = () => Promise<string>;

export function googleClient(token: TokenSource, packageName: string) {
  return async (path: string, opts: Parameters<typeof requestJson>[1] = {}) =>
    requestJson(`${PLAY_BASE}/${packageName}${path}`, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${await token()}` },
    });
}
export type GoogleClient = ReturnType<typeof googleClient>;

const money = z.object({
  currencyCode: z.string(),
  units: z.string().optional(),
  nanos: z.number().optional(),
});
export type Money = z.infer<typeof money>;

export function moneyToNumber(m: Money): number {
  return Number(m.units ?? "0") + (m.nanos ?? 0) / 1e9;
}

/** A price as Play's Money, exact to the cent. */
export function toMoney(amount: number, currencyCode: string): Money {
  const cents = Math.round(amount * 100);
  return { currencyCode, units: String(Math.floor(cents / 100)), nanos: (cents % 100) * 1e7 };
}

/** Each market's region code and currency on Play. */
const PLAY_MARKET: Record<
  StoreMarket,
  { region: string; currency: string; price: (p: MarketPrices) => number }
> = {
  US: { region: "US", currency: MARKET_PRICE.US.currency, price: (p) => marketPrice(p, "US") },
};

const basePlanSchema = z
  .object({
    basePlanId: z.string(),
    state: z.string().optional(),
    autoRenewingBasePlanType: z
      .object({ billingPeriodDuration: z.string().optional() })
      .passthrough()
      .optional(),
    regionalConfigs: z
      .array(
        z
          .object({
            regionCode: z.string(),
            price: money.optional(),
            newSubscriberAvailability: z.boolean().optional(),
          })
          .passthrough()
      )
      .optional(),
    otherRegionsConfig: z
      .object({ newSubscriberAvailability: z.boolean().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

export const playSubscriptionSchema = z
  .object({
    productId: z.string(),
    listings: z
      .array(
        z
          .object({
            languageCode: z.string(),
            title: z.string(),
            description: z.string().optional(),
          })
          .passthrough()
      )
      .optional(),
    basePlans: z.array(basePlanSchema).optional(),
  })
  .passthrough();

const listSchema = z
  .object({
    subscriptions: z.array(playSubscriptionSchema).optional(),
    nextPageToken: z.string().optional(),
  })
  .passthrough();

const convertSchema = z
  .object({ regionVersion: z.object({ version: z.string() }).optional() })
  .passthrough();

function normalize(s: z.infer<typeof playSubscriptionSchema>): PlaySubscription {
  return {
    productId: s.productId,
    listings: (s.listings ?? []).map((l) => ({
      languageCode: l.languageCode,
      title: l.title,
      description: l.description ?? null,
    })),
    basePlans: (s.basePlans ?? []).map((b) => {
      const priceIn = (market: StoreMarket) => {
        const price = b.regionalConfigs?.find(
          (r) => r.regionCode === PLAY_MARKET[market].region
        )?.price;
        return price ? moneyToNumber(price) : null;
      };
      const prices = Object.fromEntries(
        STORE_MARKETS.map((m) => [m, priceIn(m)])
      ) as LivePrices;
      return {
        basePlanId: b.basePlanId,
        state: b.state ?? "STATE_UNSPECIFIED",
        billingPeriod: b.autoRenewingBasePlanType?.billingPeriodDuration ?? null,
        prices,
        availableRegions: (b.regionalConfigs ?? [])
          .filter((r) => r.newSubscriberAvailability === true)
          .map((r) => r.regionCode)
          .sort(),
        otherRegionsAvailable: b.otherRegionsConfig?.newSubscriberAvailability === true,
      };
    }),
  };
}

export async function readGoogle(get: GoogleClient): Promise<ObservedGoogle> {
  const subscriptions: PlaySubscription[] = [];
  let pageToken: string | undefined;
  do {
    const query = `pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    // Play answers an app with no subscriptions with an empty body.
    const body = listSchema.parse((await get(`/subscriptions?${query}`)) ?? {});
    subscriptions.push(...(body.subscriptions ?? []).map(normalize));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return { subscriptions };
}

// ── Apply ───────────────────────────────────────────────────────────────────

type UpsertAction = Extract<Action, { kind: "google.subscription.upsert" }>;

/**
 * Play's current regions version, which every write must name. The price
 * conversion endpoint reports it; its converted prices are not used.
 */
async function currentRegionsVersion(get: GoogleClient): Promise<string> {
  const body = convertSchema.parse(
    await get(`/pricing:convertRegionPrices`, {
      method: "POST",
      json: { price: toMoney(1, "USD") },
    })
  );
  if (!body.regionVersion) throw new Error("Play returned no regions version");
  return body.regionVersion.version;
}

type RegionalConfig = NonNullable<z.infer<typeof basePlanSchema>["regionalConfigs"]>[number];

/**
 * The base plan's regions: each market at its exact catalog price (when the plan
 * sets prices) and open to new subscribers; every other region kept as it is
 * but closed to new subscribers. Existing subscribers are never affected.
 */
export function marketRegionalConfigs(
  existing: readonly RegionalConfig[],
  prices: MarketPrices,
  setPrice: boolean
): RegionalConfig[] {
  const marketRegions = new Set(STORE_MARKETS.map((m) => PLAY_MARKET[m].region));
  const others = existing
    .filter((r) => !marketRegions.has(r.regionCode))
    .map((r) => ({ ...r, newSubscriberAvailability: false }));
  const markets = STORE_MARKETS.map((m) => {
    const { region, currency, price } = PLAY_MARKET[m];
    const current = existing.find((r) => r.regionCode === region);
    return {
      ...current,
      regionCode: region,
      newSubscriberAvailability: true,
      price: setPrice || !current?.price ? toMoney(price(prices), currency) : current.price,
    };
  });
  return [...markets, ...others];
}

/**
 * Create the subscription or update it in place (`patch` with
 * `allowMissing=true`). Listings in other languages, other base plans and
 * every field the catalog doesn't own are carried over unchanged; prices are
 * only rewritten when the plan says so, and a price change reaches new buyers
 * only (Play keeps existing subscribers on their price cohort).
 */
async function upsertSubscription(get: GoogleClient, packageName: string, action: UpsertAction) {
  let existing: z.infer<typeof playSubscriptionSchema> | null = null;
  try {
    existing = playSubscriptionSchema.parse(await get(`/subscriptions/${action.productId}`));
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 404)) throw err;
  }

  const ours = new Set(action.listings.map((l) => l.languageCode));
  const listings = [
    ...(existing?.listings ?? []).filter((l) => !ours.has(l.languageCode)),
    ...action.listings,
  ];

  const basePlans = [...(existing?.basePlans ?? [])];
  const index = basePlans.findIndex((b) => b.basePlanId === action.basePlanId);
  const current = basePlans[index];
  if (!current) {
    basePlans.push({
      basePlanId: action.basePlanId,
      autoRenewingBasePlanType: {
        billingPeriodDuration: action.period,
        resubscribeState: "RESUBSCRIBE_STATE_ACTIVE",
        // One renewing plan per subscription, so older billing clients can buy it too.
        legacyCompatible: true,
      },
      regionalConfigs: marketRegionalConfigs([], action.prices, true),
    });
  } else {
    basePlans[index] = {
      ...current,
      regionalConfigs: marketRegionalConfigs(
        current.regionalConfigs ?? [],
        action.prices,
        action.setPrice
      ),
      // Regions Play adds later stay closed.
      ...(current.otherRegionsConfig
        ? {
            otherRegionsConfig: { ...current.otherRegionsConfig, newSubscriberAvailability: false },
          }
        : {}),
    };
  }

  const query = new URLSearchParams({
    "regionsVersion.version": await currentRegionsVersion(get),
    allowMissing: "true",
    updateMask: "listings,basePlans",
  });
  await get(`/subscriptions/${action.productId}?${query.toString()}`, {
    method: "PATCH",
    json: { ...(existing ?? {}), packageName, productId: action.productId, listings, basePlans },
  });
}

export async function applyGoogleAction(
  get: GoogleClient,
  packageName: string,
  action: Action
): Promise<void> {
  switch (action.kind) {
    case "google.subscription.upsert":
      await upsertSubscription(get, packageName, action);
      return;
    case "google.basePlan.activate":
      await get(`/subscriptions/${action.productId}/basePlans/${action.basePlanId}:activate`, {
        method: "POST",
        json: {},
      });
      return;
    default:
      throw new Error(`Google apply can't handle ${action.kind}`);
  }
}
