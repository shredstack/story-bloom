import { describe, expect, it } from "vitest";
import { expectationOf, unexpectedChanges } from "../apply";
import type { Step } from "../model";
import { readExpectation, renderMarkdown } from "../render";

const step = (overrides: Partial<Step> = {}): Step => ({
  console: "google",
  status: "change",
  target: "plus_monthly",
  message: "price $2.99 → $3.99",
  action: { kind: "google.basePlan.activate", productId: "plus_monthly", basePlanId: "monthly" },
  ...overrides,
});

describe("the merge job refuses changes the PR never showed", () => {
  it("passes when the live plan matches the PR's plan", () => {
    const steps = [step()];
    expect(unexpectedChanges(steps, expectationOf(steps, ["google"]))).toEqual([]);
  });

  it("stops on a change that appeared after the PR was planned", () => {
    const pr = [step()];
    const live = [
      step(),
      step({
        target: "plus_annual",
        action: {
          kind: "google.basePlan.activate",
          productId: "plus_annual",
          basePlanId: "annual",
        },
      }),
    ];
    expect(unexpectedChanges(live, expectationOf(pr, ["google"])).map((s) => s.target)).toEqual([
      "plus_annual",
    ]);
  });

  it("stops on every change on a console the PR couldn't read", () => {
    const live = [step({ console: "apple" })];
    expect(unexpectedChanges(live, expectationOf([], ["google", "revenuecat"]))).toEqual(live);
  });

  it("round-trips the expectation and head commit through the PR comment", () => {
    const steps = [step(), step({ status: "info", action: undefined })];
    const expectation = expectationOf(steps, ["google"], "abc123");
    const comment = renderMarkdown({ steps, skipped: [] }, "Store catalog plan", expectation);
    expect(readExpectation(comment)).toEqual(expectation);
    expect(expectation.fingerprints).toHaveLength(1);
  });
});
