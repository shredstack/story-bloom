/**
 * Applying a plan: stores first (Apple, then Play), RevenueCat second, each
 * action in plan order (which is dependency order). Stops at the first failed
 * action — nothing later runs on top of a half-made product — and the caller
 * re-reads the consoles afterwards to prove what landed.
 */
import { createInterface } from "node:readline/promises";
import { STORE_CATALOG } from "../../lib/billing/store-catalog";
import { appleClient, appleIdsFrom, applyAppleAction } from "./apple";
import { appleTokenSource, googleTokenSource, revenueCatCredentials } from "./credentials";
import { applyGoogleAction, googleClient } from "./google";
import { describeError } from "./http";
import type { Action, ConsoleKey, Observed, Step } from "./model";
import { matchAppleGroup } from "./plan";
import { applyRevenueCatAction, rcIdsFrom, revenueCatClient } from "./revenuecat";

const APPLY_ORDER: readonly ConsoleKey[] = ["apple", "google", "revenuecat"];

/** A stable identity for a planned change, so a merge can refuse steps its PR never showed. */
export function fingerprint(step: Step): string {
  return `${step.console}|${step.target}|${JSON.stringify(step.action ?? null)}`;
}

export interface Expectation {
  /** The PR's head commit the plan was made from; the merge job checks it. */
  headSha: string | null;
  /** Consoles the PR's plan covered. Every change on any other console is unexpected. */
  consoles: ConsoleKey[];
  fingerprints: string[];
}

export function expectationOf(
  steps: readonly Step[],
  consoles: readonly ConsoleKey[],
  headSha: string | null = null
): Expectation {
  return {
    headSha,
    consoles: [...consoles],
    fingerprints: steps.filter((s) => s.status === "change").map(fingerprint),
  };
}

/**
 * Changes the PR never showed. Any → the merge job stops instead of applying.
 * A console the PR's plan couldn't read showed nothing, so every change on it
 * counts; applying those needs the workflow's `without_pr_plan` break-glass.
 */
export function unexpectedChanges(steps: readonly Step[], expected: Expectation): Step[] {
  const known = new Set(expected.fingerprints);
  return steps.filter((s) => s.status === "change" && !known.has(fingerprint(s)));
}

export async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(`${question} [y/N] `)).trim().toLowerCase() === "y";
  } finally {
    rl.close();
  }
}

export interface ApplyResult {
  applied: Step[];
  failed: { step: Step; error: string } | null;
}

/** Apply every `change` step. Requires the write key set. */
export async function applyPlan(steps: readonly Step[], observed: Observed): Promise<ApplyResult> {
  const catalog = STORE_CATALOG;
  const applied: Step[] = [];
  const changes = (c: ConsoleKey) =>
    steps.flatMap((step) =>
      step.console === c && step.status === "change" && step.action
        ? [{ step, action: step.action }]
        : []
    );

  const runners: Record<ConsoleKey, () => Promise<(action: Action) => Promise<void>>> = {
    apple: async () => {
      if (!observed.apple) throw new Error("Apple wasn't read");
      const get = appleClient(appleTokenSource("write"));
      const groupIds = new Map<string, string>();
      for (const g of catalog.groups) {
        const id = matchAppleGroup(catalog, observed.apple, g.key).observedId;
        if (id) groupIds.set(g.key, id);
      }
      const ids = appleIdsFrom(observed.apple, groupIds);
      return (action) => applyAppleAction(get, ids, action);
    },
    google: async () => {
      const get = googleClient(googleTokenSource("write"), catalog.appBundleId);
      return (action) => applyGoogleAction(get, catalog.appBundleId, action);
    },
    revenuecat: async () => {
      if (!observed.revenuecat) throw new Error("RevenueCat wasn't read");
      const { apiKey, projectId } = revenueCatCredentials("write");
      const get = revenueCatClient(apiKey, projectId);
      const ids = rcIdsFrom(observed.revenuecat);
      return (action) => applyRevenueCatAction(get, ids, action);
    },
  };

  for (const c of APPLY_ORDER) {
    const todo = changes(c);
    if (todo.length === 0) continue;
    const run = await runners[c]();
    for (const { step, action } of todo) {
      try {
        await run(action);
        applied.push(step);
        console.log(`  ✓ ${c} ${step.target}: ${step.message}`);
      } catch (err) {
        const error = describeError(err);
        console.log(`  ✗ ${c} ${step.target}: ${step.message}\n    ${error}`);
        return { applied, failed: { step, error } };
      }
    }
  }
  return { applied, failed: null };
}
