#!/usr/bin/env tsx
/**
 * Put the build testers have on Play production, raise its staged rollout, or
 * halt it. Never uploads: production takes the release already on closed
 * testing, with its notes.
 *
 *   npm run store:release:android:production -- [--version-code <n>] [--rollout <1-100>] [--dry-run]
 *   npm run store:release:android:production -- --halt [--dry-run]
 *
 * Defaults: the one build released on closed testing, at 100%. Refuses a build
 * that isn't on closed testing or isn't newer than production, a lower
 * rollout, and production countries outside the store catalog's markets.
 * `--dry-run` reads Play and prints the change without making it.
 *
 * Credentials (`productionCredentials`): PLAY_PRODUCTION_SA_PATH, the keyless
 * file for `storybloom-play-production` that only promote_play_production.yml sets.
 * A dry run without it reads Play with the read-only key
 * (GOOGLE_PLAY_READ_SA_PATH), so it works from a laptop. It never uses the
 * store-catalog or release keys. Prints no key or token.
 */
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import {
  googleTokenSource,
  keySetConfigured,
  playProductionConfigured,
  playProductionTokenSource,
} from "../store-sync/credentials";
import { flagValue, run, summary } from "./cli";
import { HELD_FOR_REVIEW_NOTE, playClient } from "./play";
import { assertGooglePlayOn } from "./platforms";
import {
  changeProduction,
  parseRolloutPercent,
  parseVersionCode,
  productionCredentials,
  type ProductionAction,
} from "./play-production";

config({ path: ".env.local", override: true, quiet: true });

function parseAction(argv: readonly string[]): ProductionAction {
  const versionCode = flagValue(argv, "version-code");
  const rollout = flagValue(argv, "rollout");
  if (argv.includes("--halt")) {
    if (versionCode !== undefined || rollout !== undefined) {
      throw new Error(
        "--halt takes no --version-code or --rollout: it halts the rollout in progress"
      );
    }
    return { kind: "halt" };
  }
  return {
    kind: "release",
    versionCode: versionCode === undefined ? undefined : parseVersionCode(versionCode),
    rolloutPercent: parseRolloutPercent(rollout ?? "100"),
  };
}

async function main() {
  assertGooglePlayOn("store:release:android:production");
  const argv = process.argv.slice(2);
  const action = parseAction(argv);
  const dryRun = argv.includes("--dry-run");

  const keys = productionCredentials(
    { production: playProductionConfigured(), read: keySetConfigured("read", "google") },
    dryRun
  );
  const token = keys === "production" ? playProductionTokenSource() : googleTokenSource("read");
  const play = playClient(token, STORE_CATALOG.appBundleId);
  const { plan, missingMarkets, review } = await changeProduction(play, action, {
    dryRun,
    markets: STORE_CATALOG.markets,
  });

  if (missingMarkets.length > 0) {
    const warning = `Production isn't available in ${missingMarkets.join(", ")} yet, though the catalog sells there (Production → Countries / regions).`;
    console.warn(`! ${warning}`);
    summary(`> ⚠️ ${warning}`);
  }
  if (dryRun) {
    console.log(`✓ Dry run, ${keys} credentials: would ${plan.change}. Nothing was changed.`);
    summary(`Play production dry run: would **${plan.change}**. Nothing was changed.`);
    return;
  }
  console.log(`✓ Play production: ${plan.change}.`);
  summary(`Play production: **${plan.change}**.`);
  if (review === "held") {
    console.warn(`! ${HELD_FOR_REVIEW_NOTE}`);
    summary(`> ⚠️ ${HELD_FOR_REVIEW_NOTE}`);
    return;
  }
  summary(
    "Google reviews the change before it goes live (hours to a few days). With managed publishing on, " +
      "send it from Play Console → Publishing overview."
  );
}

run(main);
