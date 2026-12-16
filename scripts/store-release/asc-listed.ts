#!/usr/bin/env tsx
/**
 * Did an iOS upload reach App Store Connect? The `ios` job of
 * release_native.yml asks after a failed `xcodebuild -exportArchive`: an upload
 * whose reply timed out may still have landed, and Apple refuses the same
 * build number twice, so the job retries only a build that isn't listed.
 *
 *   npm run store:release:ios-listed -- --version <marketing> --build <n> [--wait-minutes <m>]
 *
 * Exit 0 when the build is listed (in any processing state), 2 when it still
 * isn't after the wait (default 5 minutes), 1 when App Store Connect can't be
 * asked. Read-only. Credentials as `store:release:ios`.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, releaseKeySet } from "../store-sync/credentials";
import { appIdFor, waitForListedBuild } from "./asc";
import { flagValue, run } from "./cli";

config({ path: ".env.local", override: true, quiet: true });

const NOT_LISTED_EXIT = 2;

function wholeNumber(name: string, value: string | undefined): number {
  const n = Number(value);
  if (value === undefined || !Number.isSafeInteger(n) || n < 0)
    throw new Error(`--${name} must be a whole number (got "${value ?? ""}")`);
  return n;
}

async function main() {
  const argv = process.argv.slice(2);
  const marketing = flagValue(argv, "version");
  if (!marketing) throw new Error("--version is required");
  const build = wholeNumber("build", flagValue(argv, "build"));
  const waitMinutes = wholeNumber("wait-minutes", flagValue(argv, "wait-minutes") ?? "5");

  const asc = appleClient(appleTokenSource(releaseKeySet("apple")));
  const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);
  const listed = await waitForListedBuild(asc, appId, marketing, build, {
    timeoutMs: waitMinutes * 60_000,
    intervalMs: 30_000,
  });
  console.log(
    listed
      ? `✓ App Store Connect lists ${marketing} (${build}).`
      : `${marketing} (${build}) isn't listed in App Store Connect after ${waitMinutes} minutes.`
  );
  if (!listed) process.exitCode = NOT_LISTED_EXIT;
}

run(main);
