#!/usr/bin/env tsx
/**
 * Write store-assets/app-review/notes.txt and the demo account name to the
 * editable iOS App Store version's App Review Information, without a new
 * build. CI runs it when the notes change on `main` (release_native.yml); a
 * release runs the same write from `store:release:ios`.
 *
 *   npm run store:review              # validates the notes, shows the target version; writes nothing
 *   npm run store:review -- --apply   # writes them
 *
 * A version that is with Apple (waiting, in review, pending release) or
 * already released is left alone. Never submits.
 *
 * Credentials: the `release` key set (ASC_RELEASE_* in CI,
 * ASC_RELEASE_PRIVATE_KEY_PATH locally); with none of those set, the
 * store-catalog write key (ASC_KEY_ID, ASC_PRIVATE_KEY_PATH) in `.env.local`.
 *
 * The demo account's sign-in name comes from APP_REVIEW_DEMO_ACCOUNT (in
 * `.env.local`, or a CI variable), never from the repo: the repo is public.
 * Its password is typed into App Store Connect by hand.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { appleClient } from "../store-sync/apple";
import { appleTokenSource, releaseKeySet } from "../store-sync/credentials";
import {
  APP_REVIEW_NOTES_PATH,
  demoAccountName,
  describeReviewDetail,
  readAppReviewNotes,
  upsertReviewDetail,
} from "./app-review";
import { appIdFor, editableAppStoreVersion } from "./asc";
import { run, summary } from "./cli";

config({ path: ".env.local", override: true, quiet: true });

async function main() {
  const apply = process.argv.slice(2).includes("--apply");
  const notes = readAppReviewNotes();
  const demoAccount = demoAccountName();
  if (apply && !demoAccount) {
    throw new Error(
      "APP_REVIEW_DEMO_ACCOUNT is unset: set it to the App Review demo account's sign-in name (.env.local locally), then re-run"
    );
  }
  console.log(`✓ ${APP_REVIEW_NOTES_PATH} is valid (${[...notes].length} characters).`);

  const asc = appleClient(appleTokenSource(releaseKeySet("apple")));
  const appId = await appIdFor(asc, STORE_CATALOG.appBundleId);
  const version = await editableAppStoreVersion(asc, appId);
  if (!version) {
    const line =
      "No editable App Store version (every version is with Apple or released); App Review notes left alone. The next release's version gets them.";
    console.log(`– ${line}`);
    summary(line);
    return;
  }

  const target = `${version.versionString} (${version.appStoreState})`;
  if (!apply) {
    console.log(
      `Would write the notes and demo account (${demoAccount ? "set" : "APP_REVIEW_DEMO_ACCOUNT unset"}) to App Store version ${target}.`
    );
    console.log("Dry run: nothing written. Re-run with --apply.");
    return;
  }
  const line = describeReviewDetail(
    await upsertReviewDetail(asc, version.id, { notes, demoAccountName: demoAccount ?? "" })
  );
  console.log(`✓ ${target}: ${line}`);
  summary(`App Store version **${target}**: ${line} Submitting stays with you.`);
}

run(main);
