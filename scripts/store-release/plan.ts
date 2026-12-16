#!/usr/bin/env tsx
/**
 * Which store needs this commit's build? The `plan` job of release_native.yml.
 *
 *   npm run store:release:plan -- [--platform android|ios|both]
 *
 * Reads the version pair from the checkout, validates the release notes, the
 * App Review notes and the store listing (a failure stops the release before
 * any build), and asks each store whether it
 * already has that build number or a higher one. A store that does is a skip,
 * not a failure: a build uploaded by hand is never uploaded again.
 *
 * Credentials: the read-only key set (`*_READ_*`) when set, else the release
 * key set's fallback. A store it can't ask (no key, or the key is refused) is
 * planned as needed, and the upload's own duplicate check decides.
 *
 * In GitHub Actions it writes `android_needed`, `ios_needed` and the versions
 * to $GITHUB_OUTPUT, and a summary.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { readVersionsFromDisk } from "../lib/native-versions";
import { appleClient } from "../store-sync/apple";
import {
  appleTokenSource,
  googleTokenSource,
  keySetConfigured,
  releaseKeySet,
  type KeySet,
} from "../store-sync/credentials";
import { describeError } from "../store-sync/http";
import { appIdFor, buildsOfVersion, hasBuildOrHigher } from "./asc";
import { flagValue, run, setOutputs, summary } from "./cli";
import { highestPlayVersionCode, playClient } from "./play";
import { readAppReviewNotes } from "./app-review";
import { readStoreListings } from "./listing";
import { readReleaseNotes } from "./release-notes";

config({ path: ".env.local", override: true, quiet: true });

type Platform = "android" | "ios";
type Decision = { needed: boolean; reason: string };

function platformsFrom(value: string): Platform[] {
  if (value === "both") return ["android", "ios"];
  if (value === "android" || value === "ios") return [value];
  throw new Error(`--platform must be android, ios or both (got "${value}")`);
}

function keysFor(store: "apple" | "google"): KeySet {
  return keySetConfigured("read", store) ? "read" : releaseKeySet(store);
}

/** A store the plan can't ask is planned as needed; the upload re-checks. */
async function decide(ask: () => Promise<Decision>): Promise<Decision> {
  try {
    return await ask();
  } catch (err) {
    return {
      needed: true,
      reason: `couldn't ask the store (${describeError(err)}); the upload re-checks`,
    };
  }
}

async function main() {
  const platforms = platformsFrom(flagValue(process.argv.slice(2), "platform") ?? "both");
  const v = readVersionsFromDisk();
  readReleaseNotes();
  readAppReviewNotes();
  readStoreListings();

  const [android, ios] = await Promise.all([
    platforms.includes("android")
      ? decide(async () => {
          const play = playClient(googleTokenSource(keysFor("google")), STORE_CATALOG.appBundleId);
          const highest = await highestPlayVersionCode(play);
          return highest >= v.androidCode
            ? { needed: false, reason: `Play already has versionCode ${highest}` }
            : { needed: true, reason: `Play's highest versionCode is ${highest}` };
        })
      : { needed: false, reason: "not selected" },
    platforms.includes("ios")
      ? decide(async () => {
          const asc = appleClient(appleTokenSource(keysFor("apple")));
          const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);
          const builds = await buildsOfVersion(asc, appId, v.iosMarketing);
          return hasBuildOrHigher(builds, v.iosBuild)
            ? {
                needed: false,
                reason: `App Store Connect already has ${v.iosMarketing} (${v.iosBuild}) or higher`,
              }
            : {
                needed: true,
                reason: `${v.iosMarketing} (${v.iosBuild}) is new to App Store Connect`,
              };
        })
      : { needed: false, reason: "not selected" },
  ]);

  const lines = [
    `Android ${v.androidName} (${v.androidCode}): ${android.needed ? "release" : "skip"} — ${android.reason}`,
    `iOS     ${v.iosMarketing} (${v.iosBuild}): ${ios.needed ? "release" : "skip"} — ${ios.reason}`,
  ];
  for (const line of lines) console.log(line);
  summary("### Store release plan");
  for (const line of lines) summary(`- ${line}`);

  setOutputs({
    android_needed: String(android.needed),
    ios_needed: String(ios.needed),
    android_code: String(v.androidCode),
    android_name: v.androidName,
    ios_build: String(v.iosBuild),
    ios_marketing: v.iosMarketing,
  });
}

run(main);
