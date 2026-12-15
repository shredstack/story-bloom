#!/usr/bin/env tsx
/**
 * Stage the catalog's subscriptions for App Review: add every subscription
 * (and subscription group) whose metadata Apple hasn't reviewed to the app's
 * draft review submission, with the App Store version while no subscription
 * is approved yet (Apple's first subscriptions ride with an app version).
 * The same thing "Add for Review" does on each product in App Store Connect.
 *
 *   npm run store:review-items                         # what it would add; writes nothing
 *   npm run store:review-items -- --apply              # adds them
 *   npm run store:review-items -- --apply --replace-rejected
 *        # a rejected submission (Unresolved Issues) refuses new items: cancel it
 *        # and stage a new draft. Local only; CI never cancels a submission.
 *
 * Never submits: a person presses "Submit for Review". Apple refuses an item
 * whose metadata is incomplete and says why; each refusal is printed and the
 * run exits 1. CI runs it after the store catalog apply
 * (sync_store_catalog.yml); `store:release:ios` runs the same staging after
 * preparing the App Store version.
 *
 * Credentials: the `release` key set (ASC_RELEASE_* in CI,
 * ASC_RELEASE_PRIVATE_KEY_PATH locally); with none of those set, the
 * store-catalog write key (ASC_KEY_ID, ASC_PRIVATE_KEY_PATH) in `.env.local`.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, releaseKeySet } from "../store-sync/credentials";
import { appIdFor } from "./asc";
import { run, summary } from "./cli";
import { stageForReview } from "./review-items";

config({ path: ".env.local", override: true, quiet: true });

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const replaceRejected = argv.includes("--replace-rejected");
  if (replaceRejected && !apply) throw new Error("--replace-rejected needs --apply");
  if (replaceRejected && process.env.GITHUB_ACTIONS === "true") {
    throw new Error("--replace-rejected cancels a submission, so it runs locally only");
  }

  const asc = appleClient(appleTokenSource(releaseKeySet("apple")));
  const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);
  const { plan, result, lines } = await stageForReview(asc, appId, STORE_CATALOG, {
    apply,
    replaceRejected,
  });
  for (const line of lines) console.log(line);
  if (plan.outcome === "stage" && !apply)
    console.log("Dry run: nothing written. Re-run with --apply.");
  if (plan.outcome === "waiting" && process.env.GITHUB_ACTIONS === "true") {
    console.log(`::warning title=Subscriptions not staged for review::${plan.message}`);
  }
  summary(`**App Review staging:** ${lines.join(" ")}`);
  if (result && result.refused.length > 0) process.exit(1);
}

run(main);
