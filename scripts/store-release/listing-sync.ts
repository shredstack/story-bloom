#!/usr/bin/env tsx
/**
 * Write store-assets/listing/ to the App Store and Google Play, without a new
 * build. CI runs it from release_native.yml on every store release and when
 * only the listing changes on `main`; a new iOS version gets it from
 * `store:release:ios` instead.
 *
 *   npm run store:listing                                  # validates, shows what each store would change; writes nothing
 *   npm run store:listing -- --apply [--platform ios|android|both]
 *
 * App Store: only the editable App Store version (and the editable app info)
 * is written; one with Apple or released is left alone, and the next
 * release's version gets the listing. Play: the store listing is app-wide, and
 * a commit goes to Google's review. Never submits anything for App Review.
 *
 * Credentials: the `release` key set (ASC_RELEASE_*, PLAY_RELEASE_* in CI);
 * with none of those set, the store-catalog write keys in `.env.local`. Play's
 * account needs "Manage store presence".
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, googleTokenSource, releaseKeySet } from "../store-sync/credentials";
import { appIdFor, editableAppStoreVersion } from "./asc";
import { flagValue, run, summary } from "./cli";
import { LISTING_DIR, readStoreListings, type AppleListing, type PlayListing } from "./listing";
import {
  applyAppStoreListing,
  describeAppStoreListing,
  describePlayListing,
  planAppStoreListing,
  planPlayListing,
  writePlayListing,
} from "./listing-stores";
import { playClient } from "./play";

config({ path: ".env.local", override: true, quiet: true });

type Platform = "android" | "ios";

function platformsFrom(value: string): Platform[] {
  if (value === "both") return ["android", "ios"];
  if (value === "android" || value === "ios") return [value];
  throw new Error(`--platform must be android, ios or both (got "${value}")`);
}

async function appStore(listing: AppleListing, apply: boolean): Promise<string> {
  const asc = appleClient(appleTokenSource(releaseKeySet("apple")));
  const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);
  const version = await editableAppStoreVersion(asc, appId);
  if (!version) {
    return "No editable App Store version (every version is with Apple or released); App Store listing left alone. The next release's version gets it.";
  }
  const plan = await planAppStoreListing(asc, appId, version.id, listing);
  if (apply) await applyAppStoreListing(asc, plan);
  return `${version.versionString} (${version.appStoreState}): ${describeAppStoreListing(plan, apply)}`;
}

async function play(listing: PlayListing, apply: boolean): Promise<string> {
  const client = playClient(googleTokenSource(releaseKeySet("google")), STORE_CATALOG.appBundleId);
  if (!apply) return describePlayListing(await planPlayListing(client, listing), "planned");
  const { changes, review } = await writePlayListing(client, listing);
  return describePlayListing(changes, review ?? "sent");
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const platforms = platformsFrom(flagValue(argv, "platform") ?? "both");
  const listings = readStoreListings();
  console.log(`✓ ${LISTING_DIR} is valid.`);

  summary("### Store listing");
  // One store at a time, in a fixed order: a failure stops the run on that store's error.
  for (const platform of platforms) {
    const line =
      platform === "ios"
        ? await appStore(listings.apple, apply)
        : await play(listings.google, apply);
    console.log(`✓ ${line}`);
    summary(`- ${line}`);
  }
  if (!apply) console.log("Dry run: nothing written. Re-run with --apply.");
}

run(main);
