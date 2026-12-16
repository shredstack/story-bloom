#!/usr/bin/env tsx
/**
 * Revoke the "Created via API" development certificates earlier iOS archives
 * left behind (those over two hours old), so this run's archive can mint its own. The `ios` job of
 * release_native.yml runs it before archiving; see asc-certificates.ts for why.
 *
 *   npm run store:release:ios-prune-dev-certs [-- --dry-run]
 *
 * Prints counts only. Credentials as `store:release:ios` (the release key: the
 * read key can't see certificates).
 */
import { config } from "dotenv";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, releaseKeySet } from "../store-sync/credentials";
import { revokeApiCreatedDevelopmentCertificates } from "./asc-certificates";
import { run, summary } from "./cli";

config({ path: ".env.local", override: true, quiet: true });

async function main() {
  const dryRun = process.argv.slice(2).includes("--dry-run");
  const asc = appleClient(appleTokenSource(releaseKeySet("apple")));
  const count = await revokeApiCreatedDevelopmentCertificates(asc, { dryRun, now: new Date() });
  if (dryRun) {
    console.log(`✓ Dry run: would revoke ${count} CI development certificate(s). Nothing changed.`);
    return;
  }
  console.log(`✓ Revoked ${count} CI development certificate(s).`);
  if (count > 0) summary(`iOS signing: revoked ${count} CI development certificate(s).`);
}

run(main);
