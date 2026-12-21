#!/usr/bin/env tsx
/**
 * Store catalog sync: compares App Store Connect, Google Play and RevenueCat
 * with `lib/billing/store-catalog.ts`.
 *
 *   npm run store:sync                     read-only plan; exit 1 on drift or a blocker
 *   npm run store:sync -- --only apple     one console (apple | google | revenuecat)
 *   npm run store:sync -- --markdown out.md   also write the plan as the PR comment
 *   npm run store:sync -- --keys read      use the read-only key set (*_READ_* names)
 *   npm run store:sync -- --fail-on blockers  exit 1 only on blockers (the PR check)
 *   npm run store:sync -- --require all    a console without credentials is a blocker,
 *                                          not a skip (every CI run passes this). "all"
 *                                          is every console the catalog sells through:
 *                                          with googlePlay: false, Google is skipped.
 *
 *   npm run store:sync:apply               plan, ask y/N, apply stores then RevenueCat, re-read
 *   … --yes                                skip the prompt (CI only)
 *   … --expect comment.md                  stop if the live plan has a change the PR's plan
 *                                          (its sticky comment) never showed
 *
 * Apply never deletes, archives or deactivates anything, and refuses to start
 * while the plan has a blocker.
 * A console whose credentials are absent is skipped and named, unless
 * `--require` lists it: then it is a blocker. Locally a skip is convenient; in
 * CI it would be a green run that compared nothing. Talks only to the three
 * console APIs: no database, and `.env.local` is the only env file it loads.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "dotenv";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { parseStoreCatalog } from "../../lib/billing/store-catalog-schema";
import { appleClient, readApple } from "./apple";
import { CONSOLE_KEYS, parseArgs, type Args } from "./args";
import {
  MissingCredentials,
  appleTokenSource,
  googleTokenSource,
  revenueCatCredentials,
} from "./credentials";
import { googleClient, readGoogle } from "./google";
import { describeError } from "./http";
import type { ConsoleKey, Observed, Plan, Step } from "./model";
import { applyPlan, confirm, expectationOf, unexpectedChanges } from "./apply";
import { consoleOff, hasBlockers, hasDrift, missingRequiredCredentials, plan } from "./plan";
import { readExpectation, renderMarkdown, renderText } from "./render";
import { readRevenueCat, revenueCatClient } from "./revenuecat";

config({ path: ".env.local", override: true, quiet: true });

/**
 * Read every selected console in parallel. A missing credential skips that
 * console, or is a blocker when `args.require` lists it.
 */
export async function observe(args: Pick<Args, "only" | "keys" | "require">): Promise<{
  observed: Observed;
  skipped: Plan["skipped"];
  readErrors: Step[];
}> {
  const catalog = STORE_CATALOG;
  const want = (c: ConsoleKey) => !args.only || args.only === c;
  const observed: Observed = {};
  const skipped: Plan["skipped"] = [];
  const readErrors: Step[] = [];

  const readers: Record<ConsoleKey, () => Promise<void>> = {
    apple: async () => {
      observed.apple = await readApple(
        appleClient(appleTokenSource(args.keys)),
        catalog.appBundleId
      );
    },
    google: async () => {
      const get = googleClient(googleTokenSource(args.keys), catalog.appBundleId);
      observed.google = await readGoogle(get);
    },
    revenuecat: async () => {
      const { apiKey, projectId } = revenueCatCredentials(args.keys);
      observed.revenuecat = await readRevenueCat(revenueCatClient(apiKey, projectId));
    },
  };

  await Promise.all(
    CONSOLE_KEYS.map(async (c) => {
      if (!want(c)) {
        skipped.push({ console: c, reason: "not selected (--only)" });
        return;
      }
      // Off in the catalog (Play before the Android launch): never read, even
      // under --require, and no warning: it's the catalog's decision, not a gap.
      const off = consoleOff(catalog, c);
      if (off) {
        skipped.push({ console: c, reason: off });
        return;
      }
      try {
        await readers[c]();
      } catch (err) {
        if (err instanceof MissingCredentials && args.require.includes(c)) {
          readErrors.push(missingRequiredCredentials(c, err.names));
        } else if (err instanceof MissingCredentials) {
          skipped.push({ console: c, reason: `no credentials (${err.names.join(", ")})` });
          // A skipped console must not pass for a checked one in a green run.
          if (process.env.GITHUB_ACTIONS === "true") {
            console.log(
              `::warning title=Store catalog: ${c} not checked::No credentials (${err.names.join(", ")}), so ${c} was neither read nor compared.`
            );
          }
        } else {
          readErrors.push({
            console: c,
            status: "blocker",
            target: "read",
            message: `couldn't read the console: ${describeError(err)}`,
          });
        }
      }
    })
  );
  return { observed, skipped, readErrors };
}

/** Catalog problems the schema can't see: a review screenshot path that doesn't exist. */
function fileBlockers(): Step[] {
  return STORE_CATALOG.products.flatMap((p) =>
    p.status !== "legacy" && p.reviewScreenshot && !existsSync(p.reviewScreenshot)
      ? [
          {
            console: "apple" as const,
            status: "blocker" as const,
            target: p.id,
            message: `review screenshot ${p.reviewScreenshot} doesn't exist`,
          },
        ]
      : []
  );
}

export async function buildPlan(
  args: Pick<Args, "only" | "keys" | "require">
): Promise<Plan & { observed: Observed }> {
  parseStoreCatalog(STORE_CATALOG);
  const { observed, skipped, readErrors } = await observe(args);
  const files = !args.only || args.only === "apple" ? fileBlockers() : [];
  return {
    steps: [...readErrors, ...files, ...plan(STORE_CATALOG, observed)],
    skipped,
    observed,
  };
}

function planned(result: Plan): ConsoleKey[] {
  return CONSOLE_KEYS.filter(
    (c) =>
      !result.skipped.some((s) => s.console === c) &&
      !result.steps.some((s) => s.console === c && s.target === "read" && s.status === "blocker")
  );
}

/** Append to the GitHub job summary when running in Actions. */
function summarize(markdown: string) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

async function runApply(args: Args): Promise<number> {
  if (args.keys !== "write") throw new Error("--apply uses the write key set; drop --keys read");
  const result = await buildPlan(args);
  console.log(renderText(result));

  if (hasBlockers(result.steps)) {
    console.log("\nNot applying: fix the blockers first.");
    return 1;
  }
  const changes = result.steps.filter((s) => s.status === "change");
  if (changes.length === 0) {
    console.log("\nNothing to apply.");
    return 0;
  }
  if (args.expect) {
    const surprise = unexpectedChanges(
      result.steps,
      readExpectation(readFileSync(args.expect, "utf8"))
    );
    if (surprise.length > 0) {
      console.log("\nNot applying: the live plan has changes the PR's plan never showed:");
      for (const s of surprise) console.log(`  ${s.console} ${s.target}: ${s.message}`);
      summarize(
        `### Store catalog apply stopped\n\nThe live plan has ${surprise.length} change(s) the PR never showed (a console changed after the PR was planned, or the PR's plan couldn't read it). Re-plan on a new PR, or read the plan in this run's log and re-run with \`without_pr_plan\`.`
      );
      return 1;
    }
  }
  if (!args.yes && !(await confirm(`\nApply ${changes.length} change(s)?`))) {
    console.log("Not applied.");
    return 1;
  }

  console.log("\nApplying:");
  const { applied, failed } = await applyPlan(result.steps, result.observed);

  console.log("\nRe-reading the consoles…");
  const after = await buildPlan(args);
  console.log(renderText(after));
  summarize(
    [
      `### Store catalog apply: ${applied.length} of ${changes.length} change(s) applied${failed ? " — stopped on a failure" : ""}`,
      ...applied.map((s) => `- ✅ ${s.console} \`${s.target}\`: ${s.message}`),
      ...(failed
        ? [
            `- ❌ ${failed.step.console} \`${failed.step.target}\`: ${failed.step.message} — ${failed.error}`,
          ]
        : []),
      "",
      renderMarkdown(after, "After apply"),
    ].join("\n")
  );
  if (failed) return 1;
  if (hasDrift(after.steps)) {
    console.log("\nDrift remains after apply.");
    return 1;
  }
  console.log("\nApplied; the consoles match the catalog.");
  return 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.apply) process.exit(await runApply(args));

  const result = await buildPlan(args);
  console.log(renderText(result));
  if (args.markdown) {
    // The PR job passes its head commit so the merge job can tie the comment to it.
    const expectation = expectationOf(
      result.steps,
      planned(result),
      process.env.STORE_PLAN_HEAD_SHA || null
    );
    writeFileSync(args.markdown, `${renderMarkdown(result, "Store catalog plan", expectation)}\n`);
  }

  const failed = args.failOn === "blockers" ? hasBlockers(result.steps) : hasDrift(result.steps);
  console.log(
    failed
      ? `\n${hasBlockers(result.steps) ? "Blockers found" : "Drift found"}: the consoles don't match the catalog.`
      : "\nNo drift."
  );
  process.exit(failed ? 1 : 0);
}

if (process.argv[1]?.endsWith("store-sync/index.ts")) {
  main().catch((err) => {
    console.error(describeError(err));
    process.exit(2);
  });
}
