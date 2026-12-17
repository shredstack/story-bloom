/**
 * RevenueCat adapter (API v2, Project Configuration). Reads apps, products,
 * entitlements, offerings with their packages, and webhooks into
 * `ObservedRevenueCat`. Configuration endpoints allow 60 requests a minute;
 * `request` honours `Retry-After` and `backoff_ms` on a 429.
 */
import { z } from "zod";
import { requestJson } from "./http";
import {
  RC_BILLING_APP_TYPE,
  type Action,
  type ObservedRevenueCat,
  type RcApp,
  type RcPackage,
  type RcProductRef,
  type RcWebhook,
} from "./model";

export const RC_BASE = "https://api.revenuecat.com/v2";

export function revenueCatClient(apiKey: string, projectId: string) {
  return async (path: string, opts: Parameters<typeof requestJson>[1] = {}) =>
    requestJson(path.startsWith("http") ? path : `${RC_BASE}/projects/${projectId}${path}`, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${apiKey}` },
    });
}
export type RevenueCatClient = ReturnType<typeof revenueCatClient>;

function list<T extends z.ZodTypeAny>(item: T) {
  return z
    .object({ items: z.array(item), next_page: z.string().nullable().optional() })
    .passthrough();
}

const flag = z.boolean().optional();

const appSchema = z
  .object({
    id: z.string(),
    type: z.string(),
    app_store: z
      .object({
        bundle_id: z.string().nullable().optional(),
        subscription_key_configured: flag,
        app_store_connect_api_key_configured: flag,
      })
      .passthrough()
      .optional(),
    play_store: z
      .object({
        package_name: z.string().nullable().optional(),
        play_service_account_credentials_configured: flag,
      })
      .passthrough()
      .optional(),
    rc_billing: z
      .object({
        stripe_account_id: z.string().nullable().optional(),
        app_name: z.string().nullable().optional(),
        support_email: z.string().nullable().optional(),
        // Deprecated names for the last two; read in case an older app still has only these.
        seller_company_name: z.string().nullable().optional(),
        seller_company_support_email: z.string().nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

type RcAppBody = z.infer<typeof appSchema>;

function credentialsConfigured(app: RcAppBody): boolean | null {
  if (app.type === "app_store") {
    return (
      app.app_store?.subscription_key_configured === true &&
      app.app_store.app_store_connect_api_key_configured === true
    );
  }
  if (app.type === "play_store") {
    return app.play_store?.play_service_account_credentials_configured === true;
  }
  if (app.type === RC_BILLING_APP_TYPE) {
    // RevenueCat Billing charges through the connected Stripe account.
    return !!app.rc_billing?.stripe_account_id;
  }
  return null;
}

const productSchema = z
  .object({
    id: z.string(),
    app_id: z.string(),
    store_identifier: z.string(),
    state: z.string(),
    subscription: z
      .object({ duration: z.string().nullable().optional() })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

const entitlementSchema = z
  .object({
    id: z.string(),
    lookup_key: z.string(),
    products: list(z.object({ id: z.string() }).passthrough()).optional(),
  })
  .passthrough();

const packageSchema = z
  .object({
    id: z.string(),
    lookup_key: z.string(),
    products: list(z.object({ product: z.object({ id: z.string() }).passthrough() })).optional(),
  })
  .passthrough();

const offeringSchema = z
  .object({
    id: z.string(),
    lookup_key: z.string(),
    is_current: z.boolean(),
    packages: list(packageSchema).optional(),
  })
  .passthrough();

const webhookSchema = z
  .object({
    id: z.string(),
    url: z.string(),
    environment: z.string().nullable().optional(),
    event_types: z.array(z.string()).nullable().optional(),
    app_id: z.string().nullable().optional(),
  })
  .passthrough();

/** RevenueCat's `next_page` is a path from the API root, e.g. `/v2/projects/…`. */
function absolute(next: string): string {
  return next.startsWith("http") ? next : `https://api.revenuecat.com${next}`;
}

async function all<T extends z.ZodTypeAny>(
  get: RevenueCatClient,
  path: string,
  item: T
): Promise<z.infer<T>[]> {
  const out: z.infer<T>[] = [];
  let next: string | null | undefined = path;
  while (next) {
    const body = list(item).parse(await get(next));
    out.push(...body.items);
    next = body.next_page ? absolute(body.next_page) : null;
  }
  return out;
}

/** An expanded sub-list that spilled past one page is read in full. */
async function rest<T extends z.ZodTypeAny>(
  get: RevenueCatClient,
  first: { items: z.infer<T>[]; next_page?: string | null } | undefined,
  item: T
): Promise<z.infer<T>[]> {
  if (!first) return [];
  if (!first.next_page) return first.items;
  return [...first.items, ...(await all(get, absolute(first.next_page), item))];
}

export async function readApps(get: RevenueCatClient): Promise<RcApp[]> {
  const apps = await all(get, `/apps?limit=100`, appSchema);
  return apps.map((a) => ({
    id: a.id,
    type: a.type,
    storeId: a.app_store?.bundle_id ?? a.play_store?.package_name ?? null,
    credentialsConfigured: credentialsConfigured(a),
    ...(a.type === RC_BILLING_APP_TYPE
      ? {
          appName: a.rc_billing?.app_name ?? a.rc_billing?.seller_company_name ?? null,
          supportEmail:
            a.rc_billing?.support_email ?? a.rc_billing?.seller_company_support_email ?? null,
        }
      : {}),
  }));
}

export async function readWebhooks(get: RevenueCatClient): Promise<RcWebhook[]> {
  const webhooks = await all(get, `/integrations/webhooks?limit=100`, webhookSchema);
  return webhooks.map((w) => ({
    id: w.id,
    url: w.url,
    environment: w.environment ?? null,
    eventTypes: w.event_types ?? null,
    appId: w.app_id ?? null,
  }));
}

export async function readRevenueCat(get: RevenueCatClient): Promise<ObservedRevenueCat> {
  // Sequential on purpose: five calls, well inside 60 a minute, and no burst.
  const apps = await readApps(get);
  const products = await all(get, `/products?limit=100`, productSchema);
  const entitlements = await all(
    get,
    `/entitlements?limit=100&expand=items.product`,
    entitlementSchema
  );
  const offerings = await all(
    get,
    `/offerings?limit=100&expand=items.package.product`,
    offeringSchema
  );
  const webhooks = await readWebhooks(get);

  const productRef = z.object({ id: z.string() }).passthrough();
  const packageProductRef = z.object({ product: productRef });

  return {
    apps,
    products: products.map((p) => ({
      id: p.id,
      appId: p.app_id,
      storeIdentifier: p.store_identifier,
      state: p.state,
      duration: p.subscription?.duration ?? null,
    })),
    entitlements: await Promise.all(
      entitlements.map(async (e) => ({
        id: e.id,
        lookupKey: e.lookup_key,
        productIds: (await rest(get, e.products, productRef)).map((p) => p.id),
      }))
    ),
    offerings: await Promise.all(
      offerings.map(async (o) => ({
        id: o.id,
        lookupKey: o.lookup_key,
        isCurrent: o.is_current,
        packages: await Promise.all(
          (await rest(get, o.packages, packageSchema)).map(
            async (p): Promise<RcPackage> => ({
              id: p.id,
              lookupKey: p.lookup_key,
              productIds: (await rest(get, p.products, packageProductRef)).map((x) => x.product.id),
            })
          )
        ),
      }))
    ),
    webhooks,
  };
}

// ── Apply ───────────────────────────────────────────────────────────────────

/** Ids RevenueCat assigns, filled in as the apply creates things. */
export interface RcIds {
  productId: (ref: RcProductRef) => string | undefined;
  addProduct: (ref: RcProductRef, id: string) => void;
  entitlementId: Map<string, string>;
  offeringId: Map<string, string>;
  /** `${offering}/${packageLookupKey}` → package id. */
  packageId: Map<string, string>;
}

export function rcIdsFrom(observed: ObservedRevenueCat): RcIds {
  const products = new Map(observed.products.map((p) => [`${p.appId}|${p.storeIdentifier}`, p.id]));
  return {
    productId: (ref) => products.get(`${ref.appId}|${ref.storeIdentifier}`),
    addProduct: (ref, id) => products.set(`${ref.appId}|${ref.storeIdentifier}`, id),
    entitlementId: new Map(observed.entitlements.map((e) => [e.lookupKey, e.id])),
    offeringId: new Map(observed.offerings.map((o) => [o.lookupKey, o.id])),
    packageId: new Map(
      observed.offerings.flatMap((o) =>
        o.packages.map((p) => [`${o.lookupKey}/${p.lookupKey}`, p.id] as const)
      )
    ),
  };
}

const createdId = z.object({ id: z.string() }).passthrough();

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new Error(`RevenueCat apply: ${what} is unknown (did an earlier step fail?)`);
  return value;
}

export async function applyRevenueCatAction(
  get: RevenueCatClient,
  ids: RcIds,
  action: Action
): Promise<void> {
  const product = (ref: RcProductRef) =>
    need(ids.productId(ref), `product ${ref.storeIdentifier} on ${ref.appId}`);
  switch (action.kind) {
    case "rc.product.create": {
      const body = await get(`/products`, {
        method: "POST",
        json: {
          store_identifier: action.storeIdentifier,
          app_id: action.appId,
          type: "subscription",
          display_name: action.displayName,
        },
      });
      ids.addProduct(
        { appId: action.appId, storeIdentifier: action.storeIdentifier },
        createdId.parse(body).id
      );
      return;
    }
    case "rc.entitlement.create": {
      const body = await get(`/entitlements`, {
        method: "POST",
        json: { lookup_key: action.lookupKey, display_name: action.displayName },
      });
      ids.entitlementId.set(action.lookupKey, createdId.parse(body).id);
      return;
    }
    case "rc.entitlement.attach": {
      const id = need(ids.entitlementId.get(action.lookupKey), `entitlement ${action.lookupKey}`);
      await get(`/entitlements/${id}/actions/attach_products`, {
        method: "POST",
        json: { product_ids: action.storeIdentifiers.map(product) },
      });
      return;
    }
    case "rc.offering.create": {
      const body = await get(`/offerings`, {
        method: "POST",
        json: { lookup_key: action.lookupKey, display_name: action.displayName },
      });
      ids.offeringId.set(action.lookupKey, createdId.parse(body).id);
      return;
    }
    case "rc.offering.makeCurrent": {
      const id = need(ids.offeringId.get(action.lookupKey), `offering ${action.lookupKey}`);
      await get(`/offerings/${id}`, { method: "POST", json: { is_current: true } });
      return;
    }
    case "rc.package.create": {
      const offering = need(ids.offeringId.get(action.offering), `offering ${action.offering}`);
      const body = await get(`/offerings/${offering}/packages`, {
        method: "POST",
        json: {
          lookup_key: action.lookupKey,
          display_name: action.displayName,
          position: action.position,
        },
      });
      ids.packageId.set(`${action.offering}/${action.lookupKey}`, createdId.parse(body).id);
      return;
    }
    case "rc.package.attach": {
      const id = need(
        ids.packageId.get(`${action.offering}/${action.lookupKey}`),
        `package ${action.lookupKey}`
      );
      // A package sells one product per app: take the old one off this package first.
      // It stays in the project and in its entitlement, so anyone holding it keeps access.
      if (action.replaces.length > 0) {
        await get(`/packages/${id}/actions/detach_products`, {
          method: "POST",
          json: { product_ids: action.replaces },
        });
      }
      await get(`/packages/${id}/actions/attach_products`, {
        method: "POST",
        json: { products: [{ product_id: product(action.product), eligibility_criteria: "all" }] },
      });
      return;
    }
    case "rc.webhook.update": {
      // No authorization_header: an omitted field is left as it is.
      await get(`/integrations/webhooks/${action.webhookId}`, {
        method: "POST",
        json: { url: action.url, environment: null, event_types: null, app_id: null },
      });
      return;
    }
    default:
      throw new Error(`RevenueCat apply can't handle ${action.kind}`);
  }
}
