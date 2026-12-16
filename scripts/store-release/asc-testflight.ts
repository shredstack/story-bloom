#!/usr/bin/env tsx
/**
 * After an iOS upload: wait for App Store Connect to process the build, set
 * its TestFlight "What to Test", get the App Store version ready to submit
 * (numbered to match, this build attached, "What's New" on an update; see
 * `prepareAppStoreVersion`) with its App Review notes and demo account (see
 * `upsertReviewDetail`) and the store listing from store-assets/listing/
 * (see `planAppStoreListing`), stage the catalog's unreviewed subscriptions
 * into the draft review submission with it (see `stageForReview`), and
 * optionally add it to a beta group. Uploads and submits nothing
 * (`xcodebuild -exportArchive` uploads; a person submits).
 *
 *   npm run store:release:ios -- [--version <marketing>] [--build <n>] [--notes <file>] [--group "<beta group>"]
 *
 * Defaults: the version pair in ios/App/App.xcodeproj/project.pbxproj and
 * store-assets/release-notes/en-US.txt, and store-assets/app-review/notes.txt
 * for the reviewer. Gives up after 60 minutes of
 * processing; `FAILED` / `INVALID` exit 1. Internal testers get every build on
 * their own; an external group's testers get a version's first build only
 * after Beta App Review, which this reports and doesn't wait for.
 *
 * The demo account's sign-in name comes from APP_REVIEW_DEMO_ACCOUNT (a
 * repository variable in CI, `.env.local` locally), never from the repo: the
 * repo is public. Unset, the review notes are left alone with a warning (the
 * build is up; `npm run store:review -- --apply` writes them later).
 *
 * Credentials: the `release` key set (ASC_RELEASE_* in CI,
 * ASC_RELEASE_PRIVATE_KEY_PATH locally); with none of those set, the
 * store-catalog write key (ASC_KEY_ID, ASC_PRIVATE_KEY_PATH) in `.env.local`.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { readVersionsFromDisk } from "../lib/native-versions";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, releaseKeySet } from "../store-sync/credentials";
import {
  demoAccountName,
  describeReviewDetail,
  readAppReviewNotes,
  upsertReviewDetail,
} from "./app-review";
import {
  addBuildToGroup,
  appIdFor,
  prepareAppStoreVersion,
  upsertWhatToTest,
  waitForProcessedBuild,
} from "./asc";
import { flagValue, run, summary } from "./cli";
import { readStoreListings } from "./listing";
import {
  applyAppStoreListing,
  describeAppStoreListing,
  planAppStoreListing,
} from "./listing-stores";
import { RELEASE_NOTES_PATH, readReleaseNotes } from "./release-notes";
import { stageForReview, stageWithoutFailing } from "./review-items";

config({ path: ".env.local", override: true, quiet: true });

async function main() {
  const argv = process.argv.slice(2);
  const onDisk = readVersionsFromDisk();
  const marketing = flagValue(argv, "version") ?? onDisk.iosMarketing;
  const buildArg = flagValue(argv, "build");
  const build = buildArg === undefined ? onDisk.iosBuild : Number(buildArg);
  if (!Number.isSafeInteger(build) || build < 1)
    throw new Error(`--build must be a whole number (got "${buildArg}")`);
  const notes = readReleaseNotes(flagValue(argv, "notes") ?? RELEASE_NOTES_PATH);
  const reviewNotes = readAppReviewNotes();
  const listing = readStoreListings().apple;
  const group = flagValue(argv, "group");

  const keys = releaseKeySet("apple");
  console.log(`TestFlight: ${marketing} (${build}), ${keys} key set`);
  const asc = appleClient(appleTokenSource(keys));
  const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);

  const processed = await waitForProcessedBuild(asc, appId, marketing, build, {
    timeoutMs: 60 * 60_000,
    intervalMs: 30_000,
    onWait: (state) => console.log(`  waiting: ${state}`),
  });
  console.log(`✓ ${marketing} (${build}) processed.`);

  const localization = await upsertWhatToTest(asc, processed.id, notes);
  console.log(`✓ "What to Test" ${localization}.`);

  const prepared = await prepareAppStoreVersion(asc, appId, marketing, processed.id, notes);
  const versionLine =
    prepared.outcome === "left alone"
      ? `App Store version left alone: ${prepared.reason}.`
      : `App Store version ${prepared.version} (${prepared.versionChange}) has build ${build}; ${
          prepared.whatsNewLocales === null
            ? `no "What's New" on a first release`
            : `"What's New" set in ${prepared.whatsNewLocales.join(", ") || "no locales"}`
        }. Submitting stays with you.`;
  console.log(`✓ ${versionLine}`);

  let reviewLine = "";
  let listingLine = "";
  let stagingLine = "";
  if (prepared.outcome === "prepared") {
    const demoAccount = demoAccountName();
    if (demoAccount) {
      reviewLine = describeReviewDetail(
        await upsertReviewDetail(asc, prepared.versionId, {
          notes: reviewNotes,
          demoAccountName: demoAccount,
        })
      );
      console.log(`✓ ${reviewLine}`);
    } else {
      // Never fails the release (the build is up), and never blanks a demo
      // account someone typed into App Store Connect.
      reviewLine =
        "App Review notes not written: APP_REVIEW_DEMO_ACCOUNT is unset. Set the repository variable, then run `npm run store:review -- --apply`.";
      console.log(`::warning title=App Review notes not written::${reviewLine}`);
    }
    const listingPlan = await planAppStoreListing(asc, appId, prepared.versionId, listing);
    await applyAppStoreListing(asc, listingPlan);
    listingLine = describeAppStoreListing(listingPlan, true);
    console.log(`✓ ${listingLine}`);
    // Never fails the release (the build is up): a refusal, a wait or an error is flagged for a person.
    const staging = await stageWithoutFailing(() =>
      stageForReview(asc, appId, STORE_CATALOG, { apply: true, replaceRejected: false })
    );
    stagingLine = staging.line;
    if (staging.warning === null) console.log(`✓ ${stagingLine}`);
    else console.log(`::warning title=Subscriptions not staged for review::${staging.warning}`);
  }

  if (group) {
    const { external } = await addBuildToGroup(asc, appId, processed.id, group);
    console.log(`✓ Added to TestFlight group "${group}".`);
    if (external) {
      console.log(
        "  External group: testers see the first build of a version only after Beta App Review. Submit it from TestFlight if it isn't already."
      );
    }
  }
  summary(
    `TestFlight: **${marketing} (${build})** processed; "What to Test" ${localization}.\n\n${versionLine}${reviewLine ? `\n\n${reviewLine}` : ""}${listingLine ? `\n\n${listingLine}` : ""}${stagingLine ? `\n\n${stagingLine}` : ""}`
  );
}

run(main);
