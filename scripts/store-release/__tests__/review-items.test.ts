import { describe, expect, it } from "vitest";
import { z } from "zod";
import { HttpError } from "../../store-sync/http";
import {
  appleRefusal,
  planReviewItems,
  stageWithoutFailing,
  type ReviewState,
} from "../review-items";

/** Two never-submitted subscriptions in one group, no submission yet, an editable app version. */
function fresh(edit?: (s: ReviewState) => void): ReviewState {
  const s: ReviewState = {
    appStoreVersion: { id: "asv", versionString: "1.7.1" },
    anyApproved: false,
    groups: [
      { referenceName: "StoryBloom Premium", version: { id: "gv", state: "PREPARE_FOR_SUBMISSION" } },
    ],
    subscriptions: [
      {
        productId: "storybloom_premium_monthly",
        groupReferenceName: "StoryBloom Premium",
        version: { id: "sv-m", state: "PREPARE_FOR_SUBMISSION" },
      },
      {
        productId: "storybloom_premium_annual",
        groupReferenceName: "StoryBloom Premium",
        version: { id: "sv-a", state: "PREPARE_FOR_SUBMISSION" },
      },
    ],
    submissions: [],
  };
  edit?.(s);
  return s;
}

const NO_REPLACE = { replaceRejected: false };

describe("planReviewItems", () => {
  it("stages a first submission: the app version, then subscriptions, then their group", () => {
    const plan = planReviewItems(fresh(), NO_REPLACE);
    expect(plan).toMatchObject({ outcome: "stage", submissionId: null, cancel: null });
    if (plan.outcome !== "stage") return;
    expect(plan.items.map((i) => i.id)).toEqual(["asv", "sv-m", "sv-a", "gv"]);
  });

  it("adds only what a draft doesn't already hold", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.submissions = [
          { id: "d1", state: "READY_FOR_REVIEW", itemIds: ["asv"], hasAppStoreVersion: true },
        ];
      }),
      NO_REPLACE
    );
    expect(plan).toMatchObject({ outcome: "stage", submissionId: "d1" });
    if (plan.outcome !== "stage") return;
    expect(plan.items.map((i) => i.id)).toEqual(["sv-m", "sv-a", "gv"]);
  });

  it("waits for an app version while no subscription is approved", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.appStoreVersion = null;
      }),
      NO_REPLACE
    );
    expect(plan.outcome).toBe("waiting");
    expect(plan.message).toContain("app version");
  });

  it("uses a draft's app version even when none is editable any more", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.appStoreVersion = null;
        s.submissions = [
          { id: "d1", state: "READY_FOR_REVIEW", itemIds: ["asv"], hasAppStoreVersion: true },
        ];
      }),
      NO_REPLACE
    );
    expect(plan).toMatchObject({ outcome: "stage", submissionId: "d1" });
  });

  it("stages later subscriptions without an app version once one is approved", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.anyApproved = true;
      }),
      NO_REPLACE
    );
    if (plan.outcome !== "stage") throw new Error(plan.message);
    expect(plan.items.some((i) => i.kind === "appStoreVersion")).toBe(false);
  });

  it("leaves a rejected submission alone unless asked to replace it", () => {
    const rejected = fresh((s) => {
      s.submissions = [
        { id: "r1", state: "UNRESOLVED_ISSUES", itemIds: ["asv"], hasAppStoreVersion: true },
      ];
    });
    const waiting = planReviewItems(rejected, NO_REPLACE);
    expect(waiting.outcome).toBe("waiting");
    expect(waiting.message).toContain("--replace-rejected");

    const replace = planReviewItems(rejected, { replaceRejected: true });
    expect(replace).toMatchObject({ outcome: "stage", submissionId: null, cancel: "r1" });
    if (replace.outcome !== "stage") return;
    // The new draft needs the app version again: the cancelled one held it.
    expect(replace.items[0]?.kind).toBe("appStoreVersion");
  });

  it("never adds to a submission that is with Apple", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.submissions = [
          { id: "w1", state: "WAITING_FOR_REVIEW", itemIds: [], hasAppStoreVersion: true },
        ];
      }),
      { replaceRejected: true }
    );
    expect(plan.outcome).toBe("waiting");
  });

  it("does nothing once everything is approved or staged", () => {
    const plan = planReviewItems(
      fresh((s) => {
        for (const sub of s.subscriptions) if (sub.version) sub.version.state = "APPROVED";
        if (s.groups[0]?.version) s.groups[0].version.state = "READY_FOR_REVIEW";
      }),
      NO_REPLACE
    );
    expect(plan.outcome).toBe("nothing");
  });

  it("re-stages a rejected subscription version", () => {
    const plan = planReviewItems(
      fresh((s) => {
        s.anyApproved = true;
        for (const sub of s.subscriptions) if (sub.version) sub.version.state = "APPROVED";
        if (s.groups[0]?.version) s.groups[0].version.state = "APPROVED";
        const monthly = s.subscriptions[0];
        if (monthly) monthly.version = { id: "sv-m2", state: "REJECTED" };
      }),
      NO_REPLACE
    );
    if (plan.outcome !== "stage") throw new Error(plan.message);
    expect(plan.items.map((i) => i.id)).toEqual(["sv-m2"]);
  });
});

describe("appleRefusal", () => {
  it("prints Apple's associated reason, cut short", () => {
    const territories = Array.from({ length: 170 }, (_, i) => `T${i}`).join(", ");
    const body = JSON.stringify({
      errors: [
        {
          status: "409",
          code: "STATE_ERROR.ENTITY_STATE_INVALID",
          detail: "This resource cannot be reviewed, please check associated errors to see why.",
          meta: {
            associatedErrors: {
              "/v1/subscriptionVersions/x": [
                {
                  title: "Pricing Data is missing.",
                  detail: `Subscription '1' is missing UPFRONT pricing for the following territories: ${territories}`,
                },
              ],
            },
          },
        },
      ],
    });
    const reason = appleRefusal(
      new HttpError("POST", "https://x/v1/reviewSubmissionItems", 409, body)
    );
    expect(reason).toMatch(/^Subscription '1' is missing UPFRONT pricing/);
    expect(reason.length).toBeLessThanOrEqual(301);
  });

  it("falls back to the status and body when Apple's error isn't JSON", () => {
    expect(appleRefusal(new HttpError("POST", "https://x", 500, "oops"))).toBe("500: oops");
  });
});

describe("stageWithoutFailing", () => {
  const item = { kind: "subscriptionVersion" as const, id: "sv-m", label: "storybloom_premium_monthly" };
  const stagePlan = {
    outcome: "stage" as const,
    submissionId: null,
    cancel: null,
    items: [item],
    message: "Add",
  };

  it("is clean when every item was added", async () => {
    const report = await stageWithoutFailing(async () => ({
      plan: stagePlan,
      result: { submissionId: "rs", added: [item], refused: [] },
      lines: ["Draft submission rs: added storybloom_premium_monthly."],
    }));
    expect(report).toEqual({
      line: "App Review staging: Draft submission rs: added storybloom_premium_monthly.",
      warning: null,
    });
  });

  it("is clean when there's nothing to stage", async () => {
    const report = await stageWithoutFailing(async () => ({
      plan: { outcome: "nothing", message: "Nothing." },
      result: null,
      lines: ["Nothing."],
    }));
    expect(report.warning).toBeNull();
  });

  it("warns on a refusal", async () => {
    const report = await stageWithoutFailing(async () => ({
      plan: stagePlan,
      result: { submissionId: "rs", added: [], refused: [{ item, reason: "no price" }] },
      lines: ["Apple refused storybloom_premium_monthly: no price"],
    }));
    expect(report.warning).toBe("Apple refused storybloom_premium_monthly: no price");
  });

  it("warns on a wait", async () => {
    const report = await stageWithoutFailing(async () => ({
      plan: { outcome: "waiting", message: "With Apple." },
      result: null,
      lines: ["With Apple."],
    }));
    expect(report.warning).toBe("With Apple.");
  });

  it("turns any error into a one-line warning instead of throwing", async () => {
    const report = await stageWithoutFailing(async () => {
      throw new HttpError("POST", "https://x/v1/reviewSubmissions", 409, '{"errors":\n[]}');
    });
    expect(report.warning).toMatch(/^POST https:\/\/x\/v1\/reviewSubmissions → 409/);
    expect(report.warning).not.toContain("\n");
    expect(report.line).toBe(`App Review staging failed: ${report.warning}`);
  });

  it("names the fields when Apple's response changed shape", async () => {
    const report = await stageWithoutFailing(async () => {
      z.object({ data: z.array(z.string()) }).parse({ data: "x" });
      throw new Error("unreachable");
    });
    expect(report.warning).toMatch(/^unexpected response shape \(data: /);
  });
});
