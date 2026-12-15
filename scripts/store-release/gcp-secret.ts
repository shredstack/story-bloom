#!/usr/bin/env tsx
/**
 * Write one Google Secret Manager secret to a file, readable only by its owner.
 * How CI gets a key: the keys live in Google Cloud, not GitHub, and Google
 * hands each one only to a GitHub OIDC identity whose claims say `main` and the
 * one workflow trusted with it (each Workload Identity provider's attribute
 * condition): release_native.yml for the signing keys, sync_store_catalog.yml
 * for the catalog write keys. GitHub Free can't enforce that rule; Google does.
 *
 *   npx tsx scripts/store-release/gcp-secret.ts --project <id> --secret <name> --out <file>
 *
 * Credentials: the file GOOGLE_APPLICATION_CREDENTIALS names (written by
 * google-github-actions/auth). The secret's value is never printed.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { googleScopedTokenSource, parseGoogleCredentials } from "../store-sync/credentials";
import { requestJson } from "../store-sync/http";
import { flagValue, run } from "./cli";

const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const SECRET_ID = /^[A-Za-z0-9_-]{1,255}$/;

const accessSchema = z.object({ payload: z.object({ data: z.string() }) }).passthrough();

export type TokenSource = () => Promise<string>;

/** The latest version's bytes. Exported for the tests. */
export async function accessSecret(
  token: TokenSource,
  project: string,
  secret: string
): Promise<Buffer> {
  if (!PROJECT_ID.test(project)) throw new Error(`Not a Google Cloud project id: "${project}"`);
  if (!SECRET_ID.test(secret)) throw new Error(`Not a secret name: "${secret}"`);
  const body = accessSchema.parse(
    await requestJson(
      `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${secret}/versions/latest:access`,
      { headers: { Authorization: `Bearer ${await token()}` } }
    )
  );
  const bytes = Buffer.from(body.payload.data, "base64");
  if (bytes.length === 0) throw new Error(`Secret ${secret} is empty`);
  return bytes;
}

async function main() {
  const argv = process.argv.slice(2);
  const project = flagValue(argv, "project");
  const secret = flagValue(argv, "secret");
  const out = flagValue(argv, "out");
  if (!project || !secret || !out)
    throw new Error("Usage: --project <id> --secret <name> --out <file>");
  const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!credentialsPath)
    throw new Error(
      "GOOGLE_APPLICATION_CREDENTIALS is not set (run google-github-actions/auth first)"
    );

  const token = googleScopedTokenSource(
    parseGoogleCredentials(readFileSync(credentialsPath, "utf8")),
    "https://www.googleapis.com/auth/cloud-platform"
  );
  writeFileSync(out, await accessSecret(token, project, secret), { mode: 0o600 });
  console.log(`✓ ${secret} → ${out}`);
}

if (process.argv[1]?.endsWith("gcp-secret.ts")) run(main);
