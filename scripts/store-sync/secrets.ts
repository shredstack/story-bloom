#!/usr/bin/env tsx
/**
 * Production's RevenueCat secrets, set in one pass. LOCAL ONLY: it writes
 * production secrets, so it never runs in CI (it needs a terminal to confirm,
 * and refuses when `CI` is set).
 *
 *   npm run store:secrets            read-only plan: which Vercel variables exist, whether
 *                                    the public keys match RevenueCat's, the webhook found
 *   npm run store:secrets -- --apply plan, ask y/N, then:
 *     1. generate a webhook secret (32 random bytes, hex);
 *     2. set on Vercel production: REVENUECAT_WEBHOOK_SECRET (the secret),
 *        NEXT_PUBLIC_RC_IOS_API_KEY, NEXT_PUBLIC_RC_ANDROID_API_KEY and
 *        NEXT_PUBLIC_RC_WEB_API_KEY (RevenueCat's public keys; the web one turns
 *        the website's checkout on, Phase 6), REVENUECAT_PROJECT_ID,
 *        REVENUECAT_SECRET_KEY (from REVENUECAT_SECRET_KEY_PATH, when set) and
 *        REVENUECAT_SUBSCRIPTIONS_KEY (from REVENUECAT_SUBSCRIPTIONS_KEY_PATH, when set);
 *     3. redeploy production and wait until a deployment built after the writes serves it;
 *     4. prove the live webhook accepts the new secret (a malformed payload: 400, not 403);
 *     5. only then set the RevenueCat webhook's Authorization header to `Bearer <secret>`.
 *
 * It won't start while a production deployment is building or when production
 * looks rolled back (the redeploy could put an older commit on top).
 * Between 3 and 5 production refuses RevenueCat's old header with 403; RevenueCat
 * retries a failed webhook delivery, so those events land once step 5 is done.
 * A run that stops after step 2 says whether production refuses deliveries now
 * or will on its next deploy; either way, re-run.
 *
 * Prints names, ids, booleans and key prefixes only: never a key, secret or header.
 * Reads `.env.local` only.
 */
import { randomBytes } from "node:crypto";
import { config } from "dotenv";
import { z } from "zod";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { confirm } from "./apply";
import {
  MissingCredentials,
  revenueCatCredentials,
  revenueCatSecretKeyFromFile,
  revenueCatSubscriptionsKeyFromFile,
  vercelCredentials,
} from "./credentials";
import { HttpError, describeError, request } from "./http";
import { RC_BILLING_APP_TYPE, RC_WEBHOOK_URL, type RcApp, type RcWebhook } from "./model";
import { readApps, readWebhooks, revenueCatClient, type RevenueCatClient } from "./revenuecat";
import {
  cancelDeployment,
  createEnv,
  currentProduction,
  listEnv,
  productionRedeployBlocker,
  readPublicValue,
  redeployProduction,
  updateEnv,
  vercelClient,
  waitUntilLive,
  type VercelEnvVar,
} from "./vercel";

// ── The plan (pure) ─────────────────────────────────────────────────────────

export const SECRET_VARS = {
  webhookSecret: "REVENUECAT_WEBHOOK_SECRET",
  iosKey: "NEXT_PUBLIC_RC_IOS_API_KEY",
  androidKey: "NEXT_PUBLIC_RC_ANDROID_API_KEY",
  /** The RevenueCat Billing public key: setting it turns the website's checkout on. */
  webKey: "NEXT_PUBLIC_RC_WEB_API_KEY",
  /** Not secret; the account-deletion cancel call names the project. */
  projectId: "REVENUECAT_PROJECT_ID",
  secretKey: "REVENUECAT_SECRET_KEY",
  /** v2 key that cancels a web subscription on account deletion. */
  subscriptionsKey: "REVENUECAT_SUBSCRIPTIONS_KEY",
} as const;

/** Variables that aren't secret: stored readable, so the plan can compare them. */
const PUBLIC_VARS: ReadonlySet<string> = new Set([
  SECRET_VARS.iosKey,
  SECRET_VARS.androidKey,
  SECRET_VARS.webKey,
  SECRET_VARS.projectId,
]);

/** What a variable should hold, without the value for a secret. */
export type WantedVar =
  /** A RevenueCat public key: compared with Vercel's value where Vercel lets us read it. */
  | { key: string; kind: "public"; value: string | null }
  /** A secret the run supplies (generated, or from a file): always written. */
  | { key: string; kind: "secret"; available: boolean; unavailable?: string };

export interface EnvStep {
  key: string;
  /** `blocked`: a secret whose existing variable would expose it beyond production. */
  action: "create" | "update" | "unchanged" | "skip" | "blocked";
  /** The production variable to update. */
  envId?: string;
  note: string;
  /** The existing variable's type and targets, which an update keeps. */
  scope?: string;
}

/** The first five characters, which name the key type (`appl_`, `goog_`, `sk_…`) and no more. */
export const prefix = (key: string) => `${key.slice(0, 5)}…`;

/** The variable production reads: one whose targets include `production`. */
export function productionVar(vars: readonly VercelEnvVar[], key: string): VercelEnvVar | null {
  return vars.find((v) => v.key === key && v.target.includes("production")) ?? null;
}

/**
 * Compares Vercel's production variables with what they should hold.
 * `publicValues` maps a variable's id to its value, for the non-sensitive public ones.
 */
export function planEnv(
  wanted: readonly WantedVar[],
  vars: readonly VercelEnvVar[],
  publicValues: ReadonlyMap<string, string | null>
): EnvStep[] {
  return wanted.map((w): EnvStep => {
    const live = productionVar(vars, w.key);
    const step = planVar(w, live, publicValues);
    return live ? { ...step, scope: `${live.type}; ${live.target.join(", ")}` } : step;
  });
}

function planVar(
  w: WantedVar,
  live: VercelEnvVar | null,
  publicValues: ReadonlyMap<string, string | null>
): EnvStep {
  if (w.kind === "secret") {
    if (!w.available) return { key: w.key, action: "skip", note: w.unavailable ?? "no value" };
    if (!live) return { key: w.key, action: "create", note: "missing in production" };
    // An update keeps the variable's type and targets: a new production secret must
    // not reach preview builds or `vercel env pull`.
    const extraTargets = live.target.filter((t) => t !== "production");
    const problems = [
      live.type !== "sensitive" && `is ${live.type}, not sensitive`,
      extraTargets.length > 0 && `also targets ${extraTargets.join(", ")}`,
    ].filter((x): x is string => typeof x === "string");
    if (problems.length > 0) {
      return {
        key: w.key,
        action: "blocked",
        note: `the existing variable ${problems.join(" and ")}. In Vercel, make production's a sensitive variable of its own (give other targets their own value), then re-run`,
      };
    }
    return { key: w.key, action: "update", envId: live.id, note: "set (secret; replaced)" };
  }
  if (w.value === null) {
    return { key: w.key, action: "skip", note: "RevenueCat has no public key for this app" };
  }
  if (!live) {
    return { key: w.key, action: "create", note: `missing in production → ${prefix(w.value)}` };
  }
  if (live.type === "sensitive") {
    return {
      key: w.key,
      action: "update",
      envId: live.id,
      note: `set but sensitive, so it can't be compared → ${prefix(w.value)}`,
    };
  }
  const current = publicValues.get(live.id) ?? null;
  if (current === w.value) {
    return { key: w.key, action: "unchanged", note: `matches RevenueCat (${prefix(w.value)})` };
  }
  return {
    key: w.key,
    action: "update",
    envId: live.id,
    note: `${current === null ? "empty" : `differs (${prefix(current)})`} → ${prefix(w.value)}`,
  };
}

// ── Reading ─────────────────────────────────────────────────────────────────

const publicKeysSchema = z
  .object({
    items: z.array(
      z.object({ key: z.string(), environment: z.string().nullable().optional() }).passthrough()
    ),
  })
  .passthrough();

/**
 * The production public SDK key of the app with this type (and, for a store
 * app, the catalog's bundle id). A RevenueCat Billing app has no bundle id: the
 * project has one (store:sync reports a second as a manual step).
 */
async function publicKey(
  rc: RevenueCatClient,
  apps: readonly RcApp[],
  type: "app_store" | "play_store" | typeof RC_BILLING_APP_TYPE,
  expectedPrefix: string
): Promise<string | null> {
  const matching = apps.filter(
    (a) =>
      a.type === type && (type === RC_BILLING_APP_TYPE || a.storeId === STORE_CATALOG.appBundleId)
  );
  if (matching.length !== 1) return null;
  const app = matching[0] as RcApp;
  const keys = publicKeysSchema.parse(await rc(`/apps/${app.id}/public_api_keys`)).items;
  const key = keys.find((k) => k.environment === "production");
  if (!key) return null;
  if (!isProductionKey(key.key, expectedPrefix)) {
    throw new Error(`RevenueCat's ${type} production public key doesn't look like one (${expectedPrefix}…)`);
  }
  return key.key;
}

/** A production public key: the type's prefix, and never a sandbox (`…_sb_`) key. */
export function isProductionKey(key: string, expectedPrefix: string): boolean {
  return key.startsWith(expectedPrefix) && !key.startsWith(`${expectedPrefix}sb_`);
}

interface SecretsPlan {
  webhook: RcWebhook | null;
  webhookProblem: string | null;
  projectName: string;
  productionDeploymentId: string | null;
  /** Why redeploying production now would be unsafe; null when it's safe. */
  redeployBlocker: string | null;
  steps: EnvStep[];
  secretKey: string | null;
  subscriptionsKey: string | null;
  projectId: string;
  publicKeys: { ios: string | null; android: string | null; web: string | null };
}

async function buildSecretsPlan(): Promise<SecretsPlan> {
  const { apiKey, projectId } = revenueCatCredentials("write");
  const rc = revenueCatClient(apiKey, projectId);
  const vercel = vercelCredentials();
  const get = vercelClient(vercel);

  const [webhooks, apps, vars, production] = await Promise.all([
    readWebhooks(rc),
    readApps(rc),
    listEnv(get, vercel.projectId),
    currentProduction(get, vercel.projectId),
  ]);
  const [ios, android, web, redeployBlocker] = await Promise.all([
    publicKey(rc, apps, "app_store", "appl_"),
    publicKey(rc, apps, "play_store", "goog_"),
    STORE_CATALOG.webBilling
      ? publicKey(rc, apps, RC_BILLING_APP_TYPE, "rcb_")
      : Promise.resolve(null),
    production.deploymentId
      ? productionRedeployBlocker(get, vercel.projectId, production.deploymentId)
      : Promise.resolve("Vercel reports no production deployment to redeploy from"),
  ]);
  const secretKey = revenueCatSecretKeyFromFile();
  const subscriptionsKey = revenueCatSubscriptionsKeyFromFile();

  const exact = webhooks.filter((w) => w.url === RC_WEBHOOK_URL);
  const webhook = exact.length === 1 ? (exact[0] ?? null) : null;
  const webhookProblem =
    exact.length === 0
      ? `no RevenueCat webhook to ${RC_WEBHOOK_URL}: run npm run store:sync (or create it), then re-run`
      : exact.length > 1
        ? `${exact.length} RevenueCat webhooks post to ${RC_WEBHOOK_URL}: keep one`
        : null;

  const readable = [SECRET_VARS.iosKey, SECRET_VARS.androidKey, SECRET_VARS.webKey, SECRET_VARS.projectId]
    .map((key) => productionVar(vars, key))
    .filter((v): v is VercelEnvVar => v !== null && v.type !== "sensitive");
  const publicValues = new Map(
    await Promise.all(
      readable.map(async (v) => [v.id, await readPublicValue(get, vercel.projectId, v)] as const)
    )
  );

  const wanted: WantedVar[] = [
    { key: SECRET_VARS.webhookSecret, kind: "secret", available: true },
    { key: SECRET_VARS.iosKey, kind: "public", value: ios },
    { key: SECRET_VARS.androidKey, kind: "public", value: android },
    { key: SECRET_VARS.webKey, kind: "public", value: web },
    { key: SECRET_VARS.projectId, kind: "public", value: projectId },
    {
      key: SECRET_VARS.secretKey,
      kind: "secret",
      available: secretKey !== null,
      unavailable: "REVENUECAT_SECRET_KEY_PATH is unset: left as it is",
    },
    {
      key: SECRET_VARS.subscriptionsKey,
      kind: "secret",
      available: subscriptionsKey !== null,
      unavailable: "REVENUECAT_SUBSCRIPTIONS_KEY_PATH is unset: left as it is",
    },
  ];

  return {
    webhook,
    webhookProblem,
    projectName: production.name,
    productionDeploymentId: production.deploymentId,
    redeployBlocker,
    steps: planEnv(wanted, vars, publicValues),
    secretKey,
    subscriptionsKey,
    projectId,
    publicKeys: { ios, android, web },
  };
}

function render(p: SecretsPlan): string {
  const lines = [
    `\nVercel production (${p.projectName}; serving ${p.productionDeploymentId ?? "nothing"})`,
    ...p.steps.map(
      (s) => `  ${s.action.padEnd(9)} ${s.key}: ${s.note}${s.scope ? ` [${s.scope}]` : ""}`
    ),
    "  (an update keeps the variable's type and targets, shown in brackets)",
    p.redeployBlocker
      ? `  ${"blocked".padEnd(9)} redeploy: ${p.redeployBlocker}`
      : `  ${"redeploy".padEnd(9)} production, from the deployment serving now, once the variables change`,
    "\nRevenueCat webhook",
    p.webhook
      ? `  ${"update".padEnd(9)} ${p.webhook.id}: Authorization header → Bearer <the new REVENUECAT_WEBHOOK_SECRET>, after the redeploy is live (RevenueCat never returns the current header, so it can't be compared)`
      : `  ${"blocked".padEnd(9)} ${p.webhookProblem ?? "no webhook"}`,
  ];
  return lines.join("\n");
}

// ── Apply ───────────────────────────────────────────────────────────────────

/**
 * A call that carries a secret, with any failure's response body dropped: a
 * console that echoes the request would otherwise put the secret in the output.
 */
async function withheldBody<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof HttpError) {
      throw new HttpError(err.method, err.url, err.status, "(response body withheld)");
    }
    throw err;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The live webhook's answer to `secret` with a payload it rejects as malformed.
 * The route checks the bearer first, so 400 means the secret was accepted and
 * 403 that it was refused. Nothing is queued either way. Network errors, 429 and
 * 5xx are retried inside `request`; a 403 is retried a few times too, in case an
 * edge still answers from the previous deployment just after the alias moved.
 */
export async function probeLiveWebhook(
  secret: string,
  opts: { attempts?: number; pauseMs?: number } = {}
): Promise<number> {
  const { attempts = 6, pauseMs = 5_000 } = opts;
  let status = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      status = (
        await request(RC_WEBHOOK_URL, {
          method: "POST",
          json: { event: "store-secrets-probe" },
          headers: { Authorization: `Bearer ${secret}` },
          retries: 3,
        })
      ).status;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      status = err.status;
    }
    if (status === 400) return status;
    if (attempt < attempts) await sleep(pauseMs);
  }
  return status;
}

/** How far an apply got: what production does with RevenueCat's deliveries depends on it. */
type Stage = "before-writes" | "written" | "live";

/** What to do after a run stopped at `stage`. */
export function recoveryAdvice(stage: Stage): string {
  switch (stage) {
    case "before-writes":
      return "Nothing was written. Fix the cause, then re-run.";
    case "written":
      return "Vercel production may now hold a REVENUECAT_WEBHOOK_SECRET that RevenueCat doesn't send. The deployment serving now still has the old one, but the next production deployment (this redeploy finishing later, or any merge to main) will refuse every RevenueCat delivery with 403. Re-run `npm run store:secrets -- --apply` before then; it generates a fresh secret.";
    case "live":
      return "Production now refuses RevenueCat's deliveries with 403: it holds a REVENUECAT_WEBHOOK_SECRET that RevenueCat doesn't send. Re-run `npm run store:secrets -- --apply` now; RevenueCat retries the refused deliveries once its header matches.";
  }
}

async function apply(p: SecretsPlan): Promise<number> {
  if (!p.webhook) {
    console.log(`\nNot applying: ${p.webhookProblem}`);
    return 1;
  }
  if (p.redeployBlocker) {
    console.log(`\nNot applying: ${p.redeployBlocker}.`);
    return 1;
  }
  const blockedVars = p.steps.filter((s) => s.action === "blocked").map((s) => s.key);
  if (blockedVars.length > 0) {
    console.log(`\nNot applying: fix the scope of ${blockedVars.join(", ")} first (see the plan).`);
    return 1;
  }
  if (process.env.CI) {
    console.log("\nNot applying: store:secrets writes production secrets and runs locally only.");
    return 1;
  }
  if (!(await confirm("\nWrite these to Vercel production, redeploy, then RevenueCat?"))) {
    console.log("Not applied.");
    return 1;
  }

  const vercel = vercelCredentials();
  const get = vercelClient(vercel);
  // Production may have moved while the prompt waited: check again, from what serves now.
  const { deploymentId: serving } = await currentProduction(get, vercel.projectId);
  const blocker = serving
    ? await productionRedeployBlocker(get, vercel.projectId, serving)
    : "Vercel reports no production deployment to redeploy from";
  if (blocker || !serving) {
    console.log(`\nNot applying: ${blocker}. ${recoveryAdvice("before-writes")}`);
    return 1;
  }

  const secret = randomBytes(32).toString("hex");
  const values: Record<string, string | null> = {
    [SECRET_VARS.webhookSecret]: secret,
    [SECRET_VARS.iosKey]: p.publicKeys.ios,
    [SECRET_VARS.androidKey]: p.publicKeys.android,
    [SECRET_VARS.webKey]: p.publicKeys.web,
    [SECRET_VARS.projectId]: p.projectId,
    [SECRET_VARS.secretKey]: p.secretKey,
    [SECRET_VARS.subscriptionsKey]: p.subscriptionsKey,
  };

  let stage: Stage = "before-writes";
  try {
    console.log("\nVercel:");
    for (const step of p.steps) {
      const value = values[step.key];
      if (step.action !== "create" && step.action !== "update") continue;
      if (!value) continue;
      // Set before the call: a write can land even when its response is lost.
      stage = "written";
      if (step.action === "update" && step.envId) {
        await withheldBody(updateEnv(get, vercel.projectId, step.envId, value));
      } else {
        const type = PUBLIC_VARS.has(step.key) ? "encrypted" : "sensitive";
        await withheldBody(createEnv(get, vercel.projectId, step.key, value, type));
      }
      console.log(`  ✓ ${step.action} ${step.key}`);
    }

    const writtenAt = Date.now();
    // Once more, right before the redeploy: a merge may have started during the writes.
    const lateBlocker = await productionRedeployBlocker(get, vercel.projectId, serving);
    if (lateBlocker) {
      console.log(`\nStopped before the redeploy: ${lateBlocker}. ${recoveryAdvice(stage)}`);
      return 1;
    }
    const deploymentId = await redeployProduction(get, p.projectName, serving);
    console.log(`  ✓ redeploy started: ${deploymentId}`);
    const wait = await waitUntilLive(get, vercel.projectId, deploymentId, {
      writtenAt,
      onState: (state) => console.log(`    ${state}`),
    });
    if (!wait.live) {
      console.log(`\nStopped: ${wait.reason}. ${recoveryAdvice(stage)}`);
      return 1;
    }
    stage = "live";
    console.log(`  ✓ live in production (${wait.servingId})`);
    if (wait.servingId !== deploymentId) {
      // A newer deployment went live first; ours rebuilds the older commit and,
      // left to finish, would be promoted over it.
      try {
        await cancelDeployment(get, deploymentId);
        console.log(`  ✓ cancelled ${deploymentId}: the newer ${wait.servingId} already serves`);
      } catch (err) {
        console.log(
          `  ! couldn't cancel ${deploymentId} (${describeError(err)}). If it finishes it will serve the older commit: promote ${wait.servingId} again in Vercel.`
        );
      }
    }

    const status = await probeLiveWebhook(secret);
    if (status !== 400) {
      const meaning =
        status === 403
          ? "it refused the new secret: production may read a different REVENUECAT_WEBHOOK_SECRET than the one written; check its targets in Vercel before re-running"
          : "400 was expected, so it's unclear";
      console.log(
        `\nStopped: the live webhook answered ${status} (${meaning}). RevenueCat's header was not changed. ${recoveryAdvice(stage)}`
      );
      return 1;
    }
    console.log("  ✓ the live webhook accepts the new secret");

    const { apiKey, projectId } = revenueCatCredentials("write");
    const rc = revenueCatClient(apiKey, projectId);
    await withheldBody(
      rc(`/integrations/webhooks/${p.webhook.id}`, {
        method: "POST",
        json: { authorization_header: `Bearer ${secret}` },
      })
    );
  } catch (err) {
    console.log(`\nStopped: ${describeError(err)}\n${recoveryAdvice(stage)}`);
    return 1;
  }
  console.log(`\nRevenueCat:\n  ✓ webhook ${p.webhook.id} Authorization header set`);
  console.log(
    "\nDone. RevenueCat retries the deliveries production refused during the switch. Check Integrations → the webhook shows 200s."
  );
  return 0;
}

async function main() {
  config({ path: ".env.local", override: true, quiet: true });
  const plan = await buildSecretsPlan();
  console.log(render(plan));
  if (!process.argv.includes("--apply")) {
    console.log("\nRead-only plan. Re-run with --apply to write it.");
    const blocked = !plan.webhook || plan.steps.some((s) => s.action === "blocked");
    process.exit(blocked ? 1 : 0);
  }
  process.exit(await apply(plan));
}

if (process.argv[1]?.endsWith("store-sync/secrets.ts")) {
  main().catch((err) => {
    console.error(
      err instanceof MissingCredentials ? `Missing ${err.names.join(", ")}` : describeError(err)
    );
    process.exit(2);
  });
}
