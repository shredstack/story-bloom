#!/usr/bin/env tsx
/**
 * Upload a signed Android bundle to a Play testing track.
 *
 *   npm run store:release:android -- [--aab <path>] [--track alpha|internal] [--notes <file>] [--dry-run]
 *
 * Defaults: the Gradle output path, `alpha` (closed testing), and
 * store-assets/release-notes/en-US.txt. Refuses `--track production`, a bundle
 * whose versionCode differs from android/app/build.gradle, and a versionCode
 * Play already has. `--dry-run` checks all of that against Play and uploads
 * nothing.
 *
 * Credentials: the `release` key set (PLAY_RELEASE_SA_JSON in CI,
 * PLAY_RELEASE_SA_PATH locally); with none of those set, the store-catalog write
 * key (GOOGLE_PLAY_SA_PATH) in `.env.local`. Prints no key or token.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { readVersionsFromDisk } from "../lib/native-versions";
import { googleTokenSource, releaseKeySet } from "../store-sync/credentials";
import { readAabVersionCode } from "./bundletool";
import { flagValue, run, summary } from "./cli";
import {
  HELD_FOR_REVIEW_NOTE,
  parseTestingTrack,
  playClient,
  readTrack,
  releaseToPlay,
} from "./play";
import { assertGooglePlayOn } from "./platforms";
import { RELEASE_NOTES_PATH, readReleaseNotes } from "./release-notes";
import { readFile } from "node:fs/promises";

config({ path: ".env.local", override: true, quiet: true });

const DEFAULT_AAB = "android/app/build/outputs/bundle/release/app-release.aab";

async function main() {
  assertGooglePlayOn("store:release:android");
  const argv = process.argv.slice(2);
  const track = parseTestingTrack(flagValue(argv, "track") ?? "alpha");
  const aab = flagValue(argv, "aab") ?? DEFAULT_AAB;
  const notes = readReleaseNotes(flagValue(argv, "notes") ?? RELEASE_NOTES_PATH);
  const dryRun = argv.includes("--dry-run");

  const versions = readVersionsFromDisk();
  const versionCode = await readAabVersionCode(aab);
  if (versionCode !== versions.androidCode) {
    throw new Error(
      `${aab} is versionCode ${versionCode}, but android/app/build.gradle says ${versions.androidCode}. Rebuild the bundle.`
    );
  }

  const keys = releaseKeySet("google");
  console.log(
    `Play: ${versions.androidName} (${versionCode}) → ${track}${dryRun ? " (dry run)" : ""}, ${keys} key set`
  );
  const play = playClient(googleTokenSource(keys), STORE_CATALOG.appBundleId);
  const result = await releaseToPlay(play, {
    track,
    versionCode,
    versionName: versions.androidName,
    notes,
    bundle: async () => new Uint8Array(await readFile(aab)),
    dryRun,
  });

  if (result.kind === "dry-run") {
    console.log(
      `✓ Dry run: Play's highest versionCode is ${result.highestExisting}, so ${versionCode} would upload. Nothing was uploaded.`
    );
    summary(`Play dry run: ${versionCode} is new (Play's highest is ${result.highestExisting}).`);
    return;
  }

  console.log(`✓ Released ${versionCode} (${versions.androidName}) to ${track}.`);
  summary(`Play: released **${versionCode} (${versions.androidName})** to \`${track}\`.`);
  if (result.review === "held") {
    console.warn(`! ${HELD_FOR_REVIEW_NOTE}`);
    summary(`> ⚠️ ${HELD_FOR_REVIEW_NOTE}`);
  }
  for (const r of await readTrack(play, track)) {
    console.log(
      `  ${track}: ${r.name ?? "(unnamed)"} [${(r.versionCodes ?? []).join(", ")}] ${r.status ?? ""}`
    );
  }
}

run(main);
