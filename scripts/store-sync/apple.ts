/**
 * App Store Connect adapter. Reads subscription groups, subscriptions, their
 * versioned localizations, prices, availability and review screenshots into
 * `ObservedApple`. API shapes are checked against Apple's OpenAPI spec 4.5.1
 * and live responses: localizations live on a subscription *version* (written
 * through `/v2/subscriptionLocalizations`, listed at
 * `/v1/subscriptionVersions/{id}/localizations`), and availability is
 * `subscriptionPlanAvailabilities` (`subscriptionAvailabilities` is deprecated).
 * Only the catalog's markets (the USA today) are sold, at the catalog's prices.
 * Every other territory gets Apple's equivalent of the US price, because Apple
 * won't review a subscription with any territory unpriced; availability keeps
 * those prices from ever being charged.
 */
import { z } from "zod";
import { mapLimit, request, requestJson } from "./http";
import { STORE_MARKETS, type StoreMarket } from "../../lib/billing/store-catalog";
import {
  APPLE_EDITABLE_VERSION_STATES,
  APPLE_PURCHASE_OPTIONS,
  APPLE_TERRITORY,
  APPLE_TRIAL_DURATION,
  type Action,
  type AppleIntroOffer,
  type LivePrices,
  type AppleGroup,
  type AppleSubscription,
  type Localization,
  type ObservedApple,
} from "./model";

export const ASC_BASE = "https://api.appstoreconnect.apple.com";
/** Apple tolerates a handful of parallel requests per key; 4 stays well clear of 429s. */
export const APPLE_CONCURRENCY = 4;

export type TokenSource = () => Promise<string>;

export function appleClient(token: TokenSource) {
  return async (path: string, opts: Parameters<typeof requestJson>[1] = {}) =>
    requestJson(path.startsWith("http") ? path : `${ASC_BASE}${path}`, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${await token()}` },
    });
}
export type AppleClient = ReturnType<typeof appleClient>;

// ── Response schemas (only the fields the sync reads) ───────────────────────

const ref = z.object({ type: z.string(), id: z.string() });
const links = z.object({ next: z.string().optional() }).passthrough().optional();
const paging = z
  .object({ paging: z.object({ total: z.number().optional() }).passthrough() })
  .passthrough()
  .optional();

function page<T extends z.ZodTypeAny>(item: T) {
  return z.object({ data: z.array(item), links, meta: paging }).passthrough();
}

const appSchema = z.object({
  id: z.string(),
  attributes: z.object({ bundleId: z.string() }).passthrough(),
});

const groupSchema = z.object({
  id: z.string(),
  attributes: z.object({ referenceName: z.string() }).passthrough(),
});

const subscriptionSchema = z.object({
  id: z.string(),
  attributes: z
    .object({
      name: z.string(),
      productId: z.string(),
      state: z.string(),
      subscriptionPeriod: z.string().nullable().optional(),
      groupLevel: z.number().nullable().optional(),
      multiSeatStatus: z.string().nullable().optional(),
      marketSettings: z.array(z.string()).nullable().optional(),
    })
    .passthrough(),
});

const localizationSchema = z.object({
  id: z.string(),
  attributes: z
    .object({
      locale: z.string(),
      name: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
      customAppName: z.string().nullable().optional(),
    })
    .passthrough(),
});

const versionSchema = z.object({
  id: z.string(),
  attributes: z.object({ version: z.number(), state: z.string() }).passthrough(),
});

const priceSchema = z.object({
  id: z.string(),
  attributes: z
    .object({ startDate: z.string().nullable().optional(), planType: z.string().optional() })
    .passthrough(),
  relationships: z
    .object({
      territory: z.object({ data: ref.nullable() }).optional(),
      subscriptionPricePoint: z.object({ data: ref.nullable() }).optional(),
    })
    .passthrough(),
});

const pricePointSchema = z.object({
  id: z.string(),
  attributes: z.object({ customerPrice: z.string() }).passthrough(),
});

const pricesPageSchema = page(priceSchema).extend({
  // `included` mixes price points and territories; only price points carry `customerPrice`.
  included: z
    .array(
      z.object({
        type: z.string(),
        id: z.string(),
        attributes: z.object({ customerPrice: z.string().optional() }).passthrough().optional(),
      })
    )
    .optional(),
});

const singleSchema = z.object({ data: z.object({ id: z.string() }).passthrough().nullable() });

const introOfferSchema = z.object({
  id: z.string(),
  attributes: z
    .object({
      startDate: z.string().nullable().optional(),
      endDate: z.string().nullable().optional(),
      duration: z.string().nullable().optional(),
      offerMode: z.string().nullable().optional(),
    })
    .passthrough(),
  relationships: z
    .object({ territory: z.object({ data: ref.nullable() }).optional() })
    .passthrough()
    .optional(),
});

/**
 * Introductory offers that haven't ended by `today` (YYYY-MM-DD): running now
 * or scheduled. An ended offer is history, and Apple lets a new one start.
 */
export function liveIntroOffers(
  offers: z.infer<typeof introOfferSchema>[],
  today: string
): AppleIntroOffer[] {
  return offers.flatMap((o) => {
    const territory = o.relationships?.territory?.data?.id;
    const end = o.attributes.endDate ?? null;
    if (!territory || (end !== null && end < today)) return [];
    return [
      {
        id: o.id,
        territory,
        offerMode: o.attributes.offerMode ?? "",
        duration: o.attributes.duration ?? "",
        startDate: o.attributes.startDate ?? null,
      },
    ];
  });
}

/** Follow `links.next` until the collection is exhausted. */
export async function allPages<T extends z.ZodTypeAny>(
  get: AppleClient,
  path: string,
  item: T
): Promise<z.infer<T>[]> {
  const out: z.infer<T>[] = [];
  let next: string | undefined = path;
  while (next) {
    const body = page(item).parse(await get(next));
    out.push(...body.data);
    next = body.links?.next;
  }
  return out;
}

function isoPeriod(period: string | null | undefined): string | null {
  if (period === "ONE_MONTH") return "P1M";
  if (period === "ONE_YEAR") return "P1Y";
  return period ?? null;
}

export function appleStorePeriod(period: "P1M" | "P1Y"): "ONE_MONTH" | "ONE_YEAR" {
  return period === "P1M" ? "ONE_MONTH" : "ONE_YEAR";
}

function toLocalization(l: z.infer<typeof localizationSchema>): Localization {
  return {
    id: l.id,
    locale: l.attributes.locale,
    name: l.attributes.name ?? "",
    description: l.attributes.description ?? null,
  };
}

/**
 * Today's price per territory from a subscription's price history: the entry
 * with the latest start date that has already started (null = since forever).
 */
export function currentPrices(
  prices: z.infer<typeof priceSchema>[],
  pricePoints: Map<string, number>,
  today: string
): Map<string, number> {
  const best = new Map<string, { start: string; price: number }>();
  for (const p of prices) {
    if (p.attributes.planType && p.attributes.planType !== "UPFRONT") continue;
    const territory = p.relationships.territory?.data?.id;
    const point = p.relationships.subscriptionPricePoint?.data?.id;
    const price = point ? pricePoints.get(point) : undefined;
    if (!territory || price === undefined) continue;
    const start = p.attributes.startDate ?? "";
    if (start > today) continue;
    const prev = best.get(territory);
    if (!prev || start >= prev.start) best.set(territory, { start, price });
  }
  return new Map([...best].map(([t, v]) => [t, v.price]));
}

/**
 * Territories with an upfront price that has already started (null = since
 * forever), sorted. A price scheduled for later doesn't count yet.
 */
export function pricedTerritoriesFrom(
  prices: z.infer<typeof priceSchema>[],
  today: string
): string[] {
  const priced = new Set<string>();
  for (const p of prices) {
    if (p.attributes.planType && p.attributes.planType !== "UPFRONT") continue;
    const territory = p.relationships.territory?.data?.id;
    if (!territory || (p.attributes.startDate ?? "") > today) continue;
    priced.add(territory);
  }
  return [...priced].sort();
}

async function readPricedTerritories(get: AppleClient, subscriptionId: string): Promise<string[]> {
  const prices = await allPages(
    get,
    `/v1/subscriptions/${subscriptionId}/prices?include=territory&fields[territories]=currency&limit=200`,
    priceSchema
  );
  return pricedTerritoriesFrom(prices, new Date().toISOString().slice(0, 10));
}

/** Every App Store territory id, sorted. */
async function readTerritories(get: AppleClient): Promise<string[]> {
  const territories = await allPages(
    get,
    `/v1/territories?fields[territories]=currency&limit=200`,
    z.object({ id: z.string() })
  );
  return territories.map((t) => t.id).sort();
}

const MARKET_TERRITORIES = STORE_MARKETS.map((m) => APPLE_TERRITORY[m]).join(",");

async function readPrices(get: AppleClient, subscriptionId: string): Promise<LivePrices> {
  const prices: z.infer<typeof priceSchema>[] = [];
  const points = new Map<string, number>();
  let next: string | undefined =
    `/v1/subscriptions/${subscriptionId}/prices?filter[territory]=${MARKET_TERRITORIES}` +
    `&include=subscriptionPricePoint,territory&fields[subscriptionPricePoints]=customerPrice&limit=200`;
  while (next) {
    const body = pricesPageSchema.parse(await get(next));
    prices.push(...body.data);
    for (const inc of body.included ?? []) {
      const price = inc.attributes?.customerPrice;
      if (inc.type === "subscriptionPricePoints" && price !== undefined)
        points.set(inc.id, Number(price));
    }
    next = body.links?.next;
  }
  const current = currentPrices(prices, points, new Date().toISOString().slice(0, 10));
  return Object.fromEntries(
    STORE_MARKETS.map((m) => [m, current.get(APPLE_TERRITORY[m]) ?? null])
  ) as LivePrices;
}

const availabilitySchema = z.object({
  id: z.string(),
  attributes: z
    .object({ availableInNewTerritories: z.boolean().nullable().optional() })
    .passthrough()
    .optional(),
});

async function readAvailability(get: AppleClient, subscriptionId: string) {
  const [availability] = await allPages(
    get,
    `/v1/subscriptions/${subscriptionId}/planAvailabilities?limit=10`,
    availabilitySchema
  );
  if (!availability) return null;
  const territories = await allPages(
    get,
    `/v1/subscriptionPlanAvailabilities/${availability.id}/availableTerritories?limit=200`,
    z.object({ id: z.string() })
  );
  return {
    id: availability.id,
    territories: territories.map((t) => t.id).sort(),
    availableInNewTerritories: availability.attributes?.availableInNewTerritories ?? false,
  };
}

async function readSubscription(
  get: AppleClient,
  sub: z.infer<typeof subscriptionSchema>,
  groupId: string
): Promise<AppleSubscription> {
  const [versions, localizations, prices, pricedTerritories, availability, screenshot, offers] =
    await Promise.all([
      allPages(get, `/v1/subscriptions/${sub.id}/versions?limit=50`, versionSchema),
      allPages(
        get,
        `/v1/subscriptions/${sub.id}/subscriptionLocalizations?limit=50`,
        localizationSchema
      ),
      readPrices(get, sub.id),
      readPricedTerritories(get, sub.id),
      readAvailability(get, sub.id),
      get(`/v1/subscriptions/${sub.id}/appStoreReviewScreenshot`).then((b) =>
        singleSchema.parse(b)
      ),
      allPages(
        get,
        `/v1/subscriptions/${sub.id}/introductoryOffers?include=territory&fields[territories]=currency&limit=200`,
        introOfferSchema
      ),
    ]);
  const latest = [...versions].sort((a, b) => b.attributes.version - a.attributes.version)[0];

  return {
    id: sub.id,
    productId: sub.attributes.productId,
    groupId,
    referenceName: sub.attributes.name,
    period: isoPeriod(sub.attributes.subscriptionPeriod),
    groupLevel: sub.attributes.groupLevel ?? null,
    state: sub.attributes.state,
    purchaseOptions: sub.attributes.multiSeatStatus
      ? {
          multiSeatStatus: sub.attributes.multiSeatStatus,
          marketSettings: [...(sub.attributes.marketSettings ?? [])].sort(),
        }
      : null,
    version: latest ? { id: latest.id, state: latest.attributes.state } : null,
    localizations: localizations.map(toLocalization),
    prices,
    pricedTerritories,
    availability,
    hasReviewScreenshot: screenshot.data !== null,
    introOffers: liveIntroOffers(offers, new Date().toISOString().slice(0, 10)),
  };
}

/** A territory's price points for subscriptions, ascending (the same ladder for every subscription). */
async function readLadder(
  get: AppleClient,
  subscriptionId: string,
  territory: string
): Promise<number[]> {
  const points = await allPages(
    get,
    `/v1/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${territory}` +
      `&fields[subscriptionPricePoints]=customerPrice&limit=200`,
    pricePointSchema
  );
  return [...new Set(points.map((p) => Number(p.attributes.customerPrice)))].sort((a, b) => a - b);
}

export async function readApple(get: AppleClient, bundleId: string): Promise<ObservedApple> {
  const apps = page(appSchema).parse(
    await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId`)
  );
  const app = apps.data.find((a) => a.attributes.bundleId === bundleId);
  if (!app)
    return { appId: null, priceLadders: null, territories: [], groups: [], subscriptions: [] };

  const [rawGroups, territories] = await Promise.all([
    allPages(get, `/v1/apps/${app.id}/subscriptionGroups?limit=50`, groupSchema),
    readTerritories(get),
  ]);
  const perGroup = await mapLimit(rawGroups, APPLE_CONCURRENCY, async (g) => {
    const [localizations, subs] = await Promise.all([
      allPages(
        get,
        `/v1/subscriptionGroups/${g.id}/subscriptionGroupLocalizations?limit=50`,
        localizationSchema
      ),
      allPages(get, `/v1/subscriptionGroups/${g.id}/subscriptions?limit=50`, subscriptionSchema),
    ]);
    const group: AppleGroup = {
      id: g.id,
      referenceName: g.attributes.referenceName,
      localizations: localizations.map((l) => ({
        ...toLocalization(l),
        customAppName: l.attributes.customAppName ?? null,
      })),
    };
    return { group, subs: subs.map((s) => ({ sub: s, groupId: g.id })) };
  });

  const rawSubs = perGroup.flatMap((g) => g.subs);
  const subscriptions = await mapLimit(rawSubs, APPLE_CONCURRENCY, ({ sub, groupId }) =>
    readSubscription(get, sub, groupId)
  );
  const ladderSource = rawSubs[0]?.sub.id;
  const priceLadders = ladderSource
    ? (Object.fromEntries(
        await Promise.all(
          STORE_MARKETS.map(async (m) => [m, await readLadder(get, ladderSource, APPLE_TERRITORY[m])])
        )
      ) as Record<StoreMarket, number[]>)
    : null;

  return {
    appId: app.id,
    priceLadders,
    territories,
    groups: perGroup.map((g) => g.group),
    subscriptions,
  };
}

// ── Apply ───────────────────────────────────────────────────────────────────

/** What the Apple apply knows about ids, filled in as it creates things. */
export interface AppleIds {
  appId: string;
  groupIdByKey: Map<string, string>;
  subscriptionIdByProduct: Map<string, string>;
  availabilityIdByProduct: Map<string, string>;
}

const created = z.object({ data: z.object({ id: z.string() }).passthrough() });

function rel(type: string, id: string) {
  return { data: { type, id } };
}

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new Error(`Apple apply: ${what} is unknown (did an earlier step fail?)`);
  return value;
}

/** An editable metadata version for a subscription or group, creating one when none is. */
async function editableVersion(
  get: AppleClient,
  kind: "subscription" | "subscriptionGroup",
  ownerId: string
): Promise<string> {
  const listPath =
    kind === "subscription"
      ? `/v1/subscriptions/${ownerId}/versions?limit=50`
      : `/v1/subscriptionGroups/${ownerId}/versions?limit=50`;
  const versions = await allPages(get, listPath, versionSchema);
  const editable = [...versions]
    .sort((a, b) => b.attributes.version - a.attributes.version)
    .find((v) => APPLE_EDITABLE_VERSION_STATES.has(v.attributes.state));
  if (editable) return editable.id;
  const type = kind === "subscription" ? "subscriptionVersions" : "subscriptionGroupVersions";
  const body = await get(`/v1/${type}`, {
    method: "POST",
    json: {
      data: {
        type,
        relationships: {
          [kind]: rel(kind === "subscription" ? "subscriptions" : "subscriptionGroups", ownerId),
        },
      },
    },
  });
  return created.parse(body).data.id;
}

async function upsertLocalization(
  get: AppleClient,
  kind: "subscription" | "subscriptionGroup",
  ownerId: string,
  locale: string,
  attributes: Record<string, string>
) {
  const versionId = await editableVersion(get, kind, ownerId);
  const versionType =
    kind === "subscription" ? "subscriptionVersions" : "subscriptionGroupVersions";
  const locType =
    kind === "subscription" ? "subscriptionLocalizations" : "subscriptionGroupLocalizations";
  const existing = (
    await allPages(
      get,
      `/v1/${versionType}/${versionId}/localizations?limit=50`,
      localizationSchema
    )
  ).find((l) => l.attributes.locale === locale);
  if (existing) {
    await get(`/v2/${locType}/${existing.id}`, {
      method: "PATCH",
      json: { data: { type: locType, id: existing.id, attributes } },
    });
  } else {
    await get(`/v2/${locType}`, {
      method: "POST",
      json: {
        data: {
          type: locType,
          attributes: { locale, ...attributes },
          relationships: { version: rel(versionType, versionId) },
        },
      },
    });
  }
}

/** The id of the territory's price point whose customer price is exactly `price`. */
async function pricePointAt(
  get: AppleClient,
  subscriptionId: string,
  territory: string,
  price: number
): Promise<string> {
  const points = await allPages(
    get,
    `/v1/subscriptions/${subscriptionId}/pricePoints?filter[territory]=${territory}` +
      `&fields[subscriptionPricePoints]=customerPrice&limit=200`,
    pricePointSchema
  );
  const point = points.find(
    (p) => Math.round(Number(p.attributes.customerPrice) * 100) === Math.round(price * 100)
  );
  if (!point) throw new Error(`Apple has no ${territory} price point at ${price.toFixed(2)}`);
  return point.id;
}

async function postPrice(
  get: AppleClient,
  subscriptionId: string,
  territory: string,
  pricePointId: string,
  preserveCurrentPrice: boolean
) {
  await get(`/v1/subscriptionPrices`, {
    method: "POST",
    json: {
      data: {
        type: "subscriptionPrices",
        attributes: { preserveCurrentPrice, startDate: null },
        relationships: {
          subscription: rel("subscriptions", subscriptionId),
          subscriptionPricePoint: rel("subscriptionPricePoints", pricePointId),
          territory: rel("territories", territory),
        },
      },
    },
  });
}

/**
 * Set one market's price: the territory's price point whose customer price is
 * exactly `price` (the plan has already checked it exists). One
 * `POST /v1/subscriptionPrices` per market.
 */
async function setPrice(
  get: AppleClient,
  subscriptionId: string,
  market: StoreMarket,
  price: number,
  preserveCurrentPrice: boolean
) {
  const territory = APPLE_TERRITORY[market];
  const point = await pricePointAt(get, subscriptionId, territory, price);
  await postPrice(get, subscriptionId, territory, point, preserveCurrentPrice);
}

const equalizationSchema = z.object({
  id: z.string(),
  relationships: z
    .object({ territory: z.object({ data: ref.nullable() }).optional() })
    .passthrough(),
});

/**
 * Price every territory that has none, outside the catalog's markets, at
 * Apple's equivalent of the US price point at `usdPrice` (its equalizations).
 * Re-reads what's priced first, so a partial earlier run just finishes.
 * Never changes a territory that already has a price.
 */
async function fillTerritoryPrices(get: AppleClient, subscriptionId: string, usdPrice: number) {
  const [usPoint, priced, territories] = await Promise.all([
    pricePointAt(get, subscriptionId, APPLE_TERRITORY.US, usdPrice),
    readPricedTerritories(get, subscriptionId),
    readTerritories(get),
  ]);
  const skip = new Set([...priced, ...STORE_MARKETS.map((m) => APPLE_TERRITORY[m])]);
  const missing = territories.filter((t) => !skip.has(t));
  if (missing.length === 0) return;
  const equalizations = await allPages(
    get,
    `/v1/subscriptionPricePoints/${usPoint}/equalizations?include=territory&fields[territories]=currency&limit=200`,
    equalizationSchema
  );
  const pointFor = new Map(
    equalizations.flatMap((e) => {
      const territory = e.relationships.territory?.data?.id;
      return territory ? [[territory, e.id] as const] : [];
    })
  );
  const unmatched = missing.filter((t) => !pointFor.has(t));
  if (unmatched.length > 0) {
    throw new Error(
      `Apple has no equivalent of the US ${usdPrice.toFixed(2)} price point in ${unmatched.join(", ")}`
    );
  }
  await mapLimit(missing, APPLE_CONCURRENCY, (territory) =>
    postPrice(get, subscriptionId, territory, need(pointFor.get(territory), territory), false)
  );
}

/** Available in exactly the catalog's markets; new territories never open by themselves. */
async function setAvailability(
  get: AppleClient,
  ids: AppleIds,
  productId: string,
  subscriptionId: string
) {
  const availableTerritories = {
    data: STORE_MARKETS.map((m) => ({ type: "territories", id: APPLE_TERRITORY[m] })),
  };
  const existing = ids.availabilityIdByProduct.get(productId);
  if (existing) {
    await get(`/v1/subscriptionPlanAvailabilities/${existing}`, {
      method: "PATCH",
      json: {
        data: {
          type: "subscriptionPlanAvailabilities",
          id: existing,
          attributes: { availableInNewTerritories: false },
          relationships: { availableTerritories },
        },
      },
    });
    return;
  }
  const body = await get(`/v1/subscriptionPlanAvailabilities`, {
    method: "POST",
    json: {
      data: {
        type: "subscriptionPlanAvailabilities",
        attributes: { planType: "UPFRONT", availableInNewTerritories: false },
        relationships: { subscription: rel("subscriptions", subscriptionId), availableTerritories },
      },
    },
  });
  ids.availabilityIdByProduct.set(productId, created.parse(body).data.id);
}

const reservation = z.object({
  data: z.object({
    id: z.string(),
    attributes: z
      .object({
        uploadOperations: z.array(
          z.object({
            method: z.string(),
            url: z.string(),
            offset: z.number(),
            length: z.number(),
            requestHeaders: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
          })
        ),
      })
      .passthrough(),
  }),
});

/** Reserve, upload the parts Apple asks for, then commit with the file's MD5. */
async function uploadScreenshot(get: AppleClient, subscriptionId: string, path: string) {
  const { readFileSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const { basename } = await import("node:path");
  const file = readFileSync(path);
  const reserved = reservation.parse(
    await get(`/v1/subscriptionAppStoreReviewScreenshots`, {
      method: "POST",
      json: {
        data: {
          type: "subscriptionAppStoreReviewScreenshots",
          attributes: { fileName: basename(path), fileSize: file.byteLength },
          relationships: { subscription: rel("subscriptions", subscriptionId) },
        },
      },
    })
  );
  for (const op of reserved.data.attributes.uploadOperations) {
    // The upload URL is pre-signed by Apple; it takes no bearer token.
    await request(op.url, {
      method: op.method === "PUT" ? "PUT" : "POST",
      body: new Uint8Array(file.subarray(op.offset, op.offset + op.length)),
      headers: Object.fromEntries((op.requestHeaders ?? []).map((h) => [h.name, h.value])),
    });
  }
  await get(`/v1/subscriptionAppStoreReviewScreenshots/${reserved.data.id}`, {
    method: "PATCH",
    json: {
      data: {
        type: "subscriptionAppStoreReviewScreenshots",
        id: reserved.data.id,
        attributes: {
          uploaded: true,
          sourceFileChecksum: createHash("md5").update(file).digest("hex"),
        },
      },
    },
  });
}

export function appleIdsFrom(observed: ObservedApple, groupIdByKey: Map<string, string>): AppleIds {
  return {
    appId: need(observed.appId ?? undefined, "the app"),
    groupIdByKey: new Map(groupIdByKey),
    subscriptionIdByProduct: new Map(observed.subscriptions.map((s) => [s.productId, s.id])),
    availabilityIdByProduct: new Map(
      observed.subscriptions.flatMap((s) =>
        s.availability ? [[s.productId, s.availability.id] as const] : []
      )
    ),
  };
}

/** Apply one Apple action. Actions arrive in plan order, which is dependency order. */
export async function applyAppleAction(
  get: AppleClient,
  ids: AppleIds,
  action: Action
): Promise<void> {
  const sub = (productId: string) =>
    need(ids.subscriptionIdByProduct.get(productId), `subscription ${productId}`);
  switch (action.kind) {
    case "apple.group.create": {
      const body = await get(`/v1/subscriptionGroups`, {
        method: "POST",
        json: {
          data: {
            type: "subscriptionGroups",
            attributes: { referenceName: action.referenceName },
            relationships: { app: rel("apps", ids.appId) },
          },
        },
      });
      ids.groupIdByKey.set(action.groupKey, created.parse(body).data.id);
      return;
    }
    case "apple.group.rename":
      await get(`/v1/subscriptionGroups/${action.groupId}`, {
        method: "PATCH",
        json: {
          data: {
            type: "subscriptionGroups",
            id: action.groupId,
            attributes: { referenceName: action.referenceName },
          },
        },
      });
      return;
    case "apple.groupLocalization.upsert":
      await upsertLocalization(
        get,
        "subscriptionGroup",
        need(ids.groupIdByKey.get(action.groupKey), `group ${action.groupKey}`),
        action.locale,
        {
          name: action.name,
        }
      );
      return;
    case "apple.subscription.create": {
      const body = await get(`/v1/subscriptions`, {
        method: "POST",
        json: {
          data: {
            type: "subscriptions",
            attributes: {
              productId: action.productId,
              name: action.referenceName,
              subscriptionPeriod: appleStorePeriod(action.period),
              groupLevel: action.groupLevel,
              familySharable: false,
            },
            relationships: {
              group: rel(
                "subscriptionGroups",
                need(ids.groupIdByKey.get(action.groupKey), `group ${action.groupKey}`)
              ),
            },
          },
        },
      });
      ids.subscriptionIdByProduct.set(action.productId, created.parse(body).data.id);
      return;
    }
    case "apple.subscription.update": {
      const id = sub(action.productId);
      await get(`/v1/subscriptions/${id}`, {
        method: "PATCH",
        json: {
          data: {
            type: "subscriptions",
            id,
            attributes: {
              ...(action.groupLevel !== undefined ? { groupLevel: action.groupLevel } : {}),
              ...(action.period !== undefined
                ? { subscriptionPeriod: appleStorePeriod(action.period) }
                : {}),
            },
          },
        },
      });
      return;
    }
    case "apple.purchaseOptions.set": {
      const id = sub(action.productId);
      await get(`/v1/subscriptions/${id}`, {
        method: "PATCH",
        json: {
          data: {
            type: "subscriptions",
            id,
            attributes: {
              multiSeatStatus: APPLE_PURCHASE_OPTIONS.multiSeatStatus,
              marketSettings: [...APPLE_PURCHASE_OPTIONS.marketSettings],
            },
          },
        },
      });
      return;
    }
    case "apple.localization.upsert":
      await upsertLocalization(get, "subscription", sub(action.productId), action.locale, {
        name: action.name,
        description: action.description,
      });
      return;
    case "apple.availability.set":
      await setAvailability(get, ids, action.productId, sub(action.productId));
      return;
    case "apple.price.set":
      await setPrice(
        get,
        sub(action.productId),
        action.market,
        action.price,
        action.preserveCurrentPrice
      );
      return;
    case "apple.price.fillTerritories":
      await fillTerritoryPrices(get, sub(action.productId), action.usdPrice);
      return;
    case "apple.screenshot.upload":
      await uploadScreenshot(get, sub(action.productId), action.path);
      return;
    case "apple.introOffer.create":
      // A free trial takes no price point. No start or end date: it runs from
      // approval until someone ends it in App Store Connect.
      await get(`/v1/subscriptionIntroductoryOffers`, {
        method: "POST",
        json: {
          data: {
            type: "subscriptionIntroductoryOffers",
            attributes: {
              duration: APPLE_TRIAL_DURATION[action.trial],
              offerMode: "FREE_TRIAL",
              numberOfPeriods: 1,
            },
            relationships: {
              subscription: rel("subscriptions", sub(action.productId)),
              territory: rel("territories", action.territory),
            },
          },
        },
      });
      return;
    default:
      throw new Error(`Apple apply can't handle ${action.kind}`);
  }
}
