/**
 * Console credentials, from environment variables only. A key is a file path
 * (`*_PATH`) or the file's contents (`*_PRIVATE_KEY`, `*_JSON`). CI's read
 * jobs pass the read set's contents from the `store-read` environment; the
 * write and release jobs fetch keys from Google Secret Manager to files and
 * pass paths, with Play signed in keylessly (`parseGoogleCredentials`).
 * `ci-key-wiring.test.ts` holds CI to that.
 *
 * Nothing here prints a key, a token or a header. A missing credential is
 * reported by its variable NAME only.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { GoogleAuth } from "google-auth-library";
import { SignJWT, importPKCS8 } from "jose";
import { z } from "zod";

export type ConsoleName = "apple" | "google" | "revenuecat" | "vercel";

/**
 * Which key set to read. `write` is the default and the only set apply uses;
 * `read` (`--keys read`) reads the lower-privilege keys under `*_READ_*` names,
 * so a local run can test them and the PR job can name them plainly. `release`
 * is the store-release scripts' set (`scripts/store-release/`): the
 * `store-release` environment's dedicated Play account and App Store Connect key.
 */
export type KeySet = "write" | "read" | "release";
/** The key sets that carry a RevenueCat key; releases never touch RevenueCat. */
export type CatalogKeySet = Exclude<KeySet, "release">;

const NAMES: Record<
  KeySet,
  {
    ascKeyId: string;
    ascIssuerId: string;
    ascKeyPath: string;
    ascKey: string;
    playPath: string;
    playJson: string;
  }
> = {
  write: {
    ascKeyId: "ASC_KEY_ID",
    ascIssuerId: "ASC_ISSUER_ID",
    ascKeyPath: "ASC_PRIVATE_KEY_PATH",
    ascKey: "ASC_PRIVATE_KEY",
    playPath: "GOOGLE_PLAY_SA_PATH",
    playJson: "GOOGLE_PLAY_SA_JSON",
  },
  read: {
    ascKeyId: "ASC_READ_KEY_ID",
    ascIssuerId: "ASC_READ_ISSUER_ID",
    ascKeyPath: "ASC_READ_PRIVATE_KEY_PATH",
    ascKey: "ASC_READ_PRIVATE_KEY",
    playPath: "GOOGLE_PLAY_READ_SA_PATH",
    playJson: "GOOGLE_PLAY_READ_SA_JSON",
  },
  release: {
    ascKeyId: "ASC_RELEASE_KEY_ID",
    ascIssuerId: "ASC_RELEASE_ISSUER_ID",
    ascKeyPath: "ASC_RELEASE_PRIVATE_KEY_PATH",
    ascKey: "ASC_RELEASE_PRIVATE_KEY",
    playPath: "PLAY_RELEASE_SA_PATH",
    playJson: "PLAY_RELEASE_SA_JSON",
  },
};

const REVENUECAT_KEY_NAMES: Record<CatalogKeySet, string> = {
  write: "REVENUECAT_CONFIG_API_KEY",
  read: "REVENUECAT_READ_API_KEY",
};

/** The variables that carry a key set's key material inline, rather than a path. */
export function keyContentVariables(keys: KeySet): string[] {
  const n = NAMES[keys];
  return [n.ascKey, n.playJson];
}

/** Whether any of a key set's variables for that store is set (complete or not). */
export function keySetConfigured(keys: KeySet, store: "apple" | "google"): boolean {
  const n = NAMES[keys];
  const names =
    store === "apple"
      ? [n.ascKeyId, n.ascIssuerId, n.ascKeyPath, n.ascKey]
      : [n.playPath, n.playJson];
  return names.some((name) => env(name) !== undefined);
}

/**
 * The key set a store-release script uses for one store: `release` when any of
 * its variables is set (so a half-configured release key fails loudly rather
 * than silently using another), else `write`, the local fallback in `.env.local`.
 */
export function releaseKeySet(store: "apple" | "google"): KeySet {
  return keySetConfigured("release", store) ? "release" : "write";
}

export class MissingCredentials extends Error {
  constructor(
    readonly console: ConsoleName,
    readonly names: string[]
  ) {
    super(`${console}: missing ${names.join(", ")}`);
    this.name = "MissingCredentials";
  }
}

function env(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function readKeyFile(path: string, what: string): string {
  try {
    return readFileSync(path.replace(/^~(?=\/)/, homedir()), "utf8");
  } catch {
    // The path is not secret, but its contents are: name the variable only.
    throw new Error(`Could not read the ${what} file named by its *_PATH variable`);
  }
}

// ── App Store Connect ───────────────────────────────────────────────────────

/** A bearer-token source for App Store Connect: ES256, 20-minute lifetime, re-minted before expiry. */
export function appleTokenSource(keys: KeySet = "write"): () => Promise<string> {
  const n = NAMES[keys];
  const keyId = env(n.ascKeyId);
  const issuerId = env(n.ascIssuerId);
  const keyPath = env(n.ascKeyPath);
  const keyInline = env(n.ascKey);
  const missing = [
    !keyId && n.ascKeyId,
    !issuerId && n.ascIssuerId,
    !keyPath && !keyInline && `${n.ascKeyPath} or ${n.ascKey}`,
  ].filter((x): x is string => typeof x === "string");
  if (missing.length || !keyId || !issuerId) throw new MissingCredentials("apple", missing);

  const pem = keyInline ?? readKeyFile(keyPath ?? "", "App Store Connect .p8");
  let cached: { token: string; expiresAt: number } | null = null;

  return async () => {
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.expiresAt - now > 120) return cached.token;
    const key = await importPKCS8(pem, "ES256");
    const expiresAt = now + 20 * 60;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: keyId, typ: "JWT" })
      .setIssuer(issuerId)
      .setIssuedAt(now)
      .setExpirationTime(expiresAt)
      .setAudience("appstoreconnect-v1")
      .sign(key);
    cached = { token, expiresAt };
    return token;
  };
}

// ── Google Play ─────────────────────────────────────────────────────────────

const serviceAccountSchema = z
  .object({ type: z.literal("service_account"), client_email: z.string(), private_key: z.string() })
  .passthrough();

const googleHost = (host: string) => (url: string) => {
  try {
    return new URL(url).host === host;
  } catch {
    return false;
  }
};

/**
 * The keyless credential `google-github-actions/auth` writes in CI: GitHub's
 * OIDC token exchanged through Workload Identity Federation, then the service
 * account impersonated. Only that exact shape is accepted: an external-account
 * file can otherwise name a program or a URL to fetch a token from, so the
 * token source must be a URL with no `executable` or `file`, and the token and
 * impersonation endpoints must be Google's.
 */
const githubWorkloadIdentitySchema = z
  .object({
    type: z.literal("external_account"),
    audience: z.string().startsWith("//iam.googleapis.com/projects/"),
    subject_token_type: z.literal("urn:ietf:params:oauth:token-type:jwt"),
    token_url: z.string().refine(googleHost("sts.googleapis.com")),
    service_account_impersonation_url: z
      .string()
      .refine(googleHost("iamcredentials.googleapis.com")),
    credential_source: z
      .object({
        url: z.string().url(),
        headers: z.record(z.string(), z.string()).optional(),
        format: z
          .object({ type: z.literal("json"), subject_token_field_name: z.string() })
          .optional(),
      })
      .strict(),
  })
  .passthrough();

const googleCredentialsSchema = z.union([serviceAccountSchema, githubWorkloadIdentitySchema]);

/** Parse a service-account key or a GitHub Workload Identity credential file. */
export function parseGoogleCredentials(raw: string): z.infer<typeof googleCredentialsSchema> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("The Google credentials are not valid JSON");
  }
  const credentials = googleCredentialsSchema.safeParse(parsed);
  if (!credentials.success) {
    throw new Error(
      "The Google credentials are neither a service-account key nor a GitHub Workload Identity credential"
    );
  }
  return credentials.data;
}

/** A bearer-token source for Google APIs from parsed credentials and one scope. */
export function googleScopedTokenSource(
  credentials: z.infer<typeof googleCredentialsSchema>,
  scope: string
): () => Promise<string> {
  const auth = new GoogleAuth({ credentials, scopes: [scope] });
  return async () => {
    const token = await auth.getAccessToken();
    if (!token) throw new Error("Google returned no access token");
    return token;
  };
}

/**
 * A bearer-token source for the Play Developer API (`androidpublisher` scope).
 * In CI the release key set's `PLAY_RELEASE_SA_PATH` names the keyless
 * Workload Identity file instead of a key.
 */
export function googleTokenSource(keys: KeySet = "write"): () => Promise<string> {
  const n = NAMES[keys];
  const path = env(n.playPath);
  const inline = env(n.playJson);
  if (!path && !inline) {
    throw new MissingCredentials("google", [`${n.playPath} or ${n.playJson}`]);
  }
  const raw = inline ?? readKeyFile(path ?? "", "Play credentials");
  return googleScopedTokenSource(parseGoogleCredentials(raw), PLAY_SCOPE);
}

const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";

/**
 * Play production's own credential, apart from every key set on purpose: it is
 * never a fallback, and it never falls back to another key. Only
 * promote_play_production.yml sets it, to the keyless Workload Identity file
 * for `storybloom-play-production`. The `write` (store catalog) and `release` (build)
 * identities are used by CI automatically on merges, so neither may change
 * production. A path only: no inline variant for a workflow to pass from GitHub.
 */
export const PLAY_PRODUCTION_SA_PATH = "PLAY_PRODUCTION_SA_PATH";

export function playProductionConfigured(): boolean {
  return env(PLAY_PRODUCTION_SA_PATH) !== undefined;
}

export function playProductionTokenSource(): () => Promise<string> {
  const path = env(PLAY_PRODUCTION_SA_PATH);
  if (!path) throw new MissingCredentials("google", [PLAY_PRODUCTION_SA_PATH]);
  const raw = readKeyFile(path, "Play production credentials");
  return googleScopedTokenSource(parseGoogleCredentials(raw), PLAY_SCOPE);
}

// ── RevenueCat ──────────────────────────────────────────────────────────────

export interface RevenueCatCredentials {
  apiKey: string;
  projectId: string;
}

export function revenueCatCredentials(keys: CatalogKeySet = "write"): RevenueCatCredentials {
  const keyName = REVENUECAT_KEY_NAMES[keys];
  const apiKey = env(keyName);
  const projectId = env("REVENUECAT_PROJECT_ID");
  const missing = [!apiKey && keyName, !projectId && "REVENUECAT_PROJECT_ID"].filter(
    (x): x is string => typeof x === "string"
  );
  if (!apiKey || !projectId) throw new MissingCredentials("revenuecat", missing);
  return { apiKey, projectId };
}

/**
 * The secret (`sk_…`) key `npm run store:secrets` sets as production's
 * `REVENUECAT_SECRET_KEY`, from the file `REVENUECAT_SECRET_KEY_PATH` names.
 * Null when the variable is unset: that Vercel variable is then left alone.
 */
export function revenueCatSecretKeyFromFile(): string | null {
  const path = env("REVENUECAT_SECRET_KEY_PATH");
  if (!path) return null;
  const key = readKeyFile(path, "RevenueCat secret key").trim();
  if (!key.startsWith("sk_")) {
    throw new Error("The file REVENUECAT_SECRET_KEY_PATH names doesn't hold a secret (sk_) key");
  }
  return key;
}

/**
 * The RevenueCat v2 secret key production uses to cancel a web (RevenueCat
 * Billing) subscription when its account is deleted (lib/revenuecat/webSubscriptions.ts).
 * Permission: Customer information → Subscriptions, read & write; nothing else.
 * Read from the file `REVENUECAT_SUBSCRIPTIONS_KEY_PATH` names; null when unset.
 */
export function revenueCatSubscriptionsKeyFromFile(): string | null {
  const path = env("REVENUECAT_SUBSCRIPTIONS_KEY_PATH");
  if (!path) return null;
  const key = readKeyFile(path, "RevenueCat subscriptions key").trim();
  if (!key.startsWith("sk_")) {
    throw new Error(
      "The file REVENUECAT_SUBSCRIPTIONS_KEY_PATH names doesn't hold a secret (sk_) key"
    );
  }
  return key;
}

// ── Vercel (npm run store:secrets only) ─────────────────────────────────────

export interface VercelCredentials {
  token: string;
  projectId: string;
  /** Needed only when the token can reach more than one team. */
  teamId: string | null;
}

/**
 * The token comes from the file `VERCEL_TOKEN_PATH` names, never from `.env.local`:
 * it can redeploy production and read its variables, and every script, dev server
 * and dependency loads `.env.local`. A `VERCEL_TOKEN` in the environment is refused.
 */
export function vercelCredentials(): VercelCredentials {
  if (env("VERCEL_TOKEN")) {
    throw new Error(
      "VERCEL_TOKEN is set (in .env.local or the shell): move the token to a file outside the repo, name it with VERCEL_TOKEN_PATH, and remove VERCEL_TOKEN"
    );
  }
  const tokenPath = env("VERCEL_TOKEN_PATH");
  const projectId = env("VERCEL_PROJECT_ID");
  const missing = [!tokenPath && "VERCEL_TOKEN_PATH", !projectId && "VERCEL_PROJECT_ID"].filter(
    (x): x is string => typeof x === "string"
  );
  if (!tokenPath || !projectId) throw new MissingCredentials("vercel", missing);
  const token = readKeyFile(tokenPath, "Vercel token").trim();
  if (!token) throw new Error("The file VERCEL_TOKEN_PATH names is empty");
  return { token, projectId, teamId: env("VERCEL_TEAM_ID") ?? null };
}
