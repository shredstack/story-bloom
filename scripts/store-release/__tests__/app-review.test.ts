import { describe, expect, it } from "vitest";
import type { AppleClient } from "../../store-sync/apple";
import { HttpError } from "../../store-sync/http";
import {
  APP_REVIEW_NOTES_MAX_CHARS,
  APP_REVIEW_NOTES_PATH,
  appReviewNotesProblems,
  demoAccountName,
  describeReviewDetail,
  readAppReviewNotes,
  upsertReviewDetail,
} from "../app-review";

describe("appReviewNotesProblems", () => {
  it("accepts plain notes", () => {
    expect(appReviewNotesProblems("StoryBloom writes picture stories for young readers.")).toEqual([]);
  });

  it("names every problem at once", () => {
    const problems = appReviewNotesProblems(
      `Kivi TODO add the recording. Password: hunter2 ${"x".repeat(APP_REVIEW_NOTES_MAX_CHARS)}`
    );
    expect(problems).toHaveLength(4);
    expect(problems.join(" ")).toMatch(/characters[\s\S]*Kivi[\s\S]*TODO[\s\S]*password/);
  });

  it("rejects empty notes", () => {
    expect(appReviewNotesProblems("  \n")).toEqual(["is empty"]);
  });

  it("allows the word password when no value follows", () => {
    expect(appReviewNotesProblems("The demo password is in the password field.")).toEqual([]);
  });

  it("passes the checked-in notes", () => {
    expect(() => readAppReviewNotes(APP_REVIEW_NOTES_PATH)).not.toThrow();
  });
});

describe("demoAccountName", () => {
  it("reads APP_REVIEW_DEMO_ACCOUNT, trimmed", () => {
    expect(demoAccountName({ APP_REVIEW_DEMO_ACCOUNT: "  reviewer@example.test " })).toBe(
      "reviewer@example.test"
    );
  });
  it("is null when unset or blank, so --apply refuses", () => {
    expect(demoAccountName({})).toBeNull();
    expect(demoAccountName({ APP_REVIEW_DEMO_ACCOUNT: "  " })).toBeNull();
  });
});

describe("upsertReviewDetail", () => {
  type Call = { path: string; method: string; json?: unknown };
  const input = { notes: "the notes", demoAccountName: "reviewer@example.com" };

  function client(detail: Record<string, unknown> | null | "404") {
    const calls: Call[] = [];
    const asc: AppleClient = async (path, opts = {}) => {
      calls.push({ path, method: opts.method ?? "GET", json: opts.json });
      if (opts.method) return {};
      if (detail === "404") throw new HttpError("GET", `https://x${path}`, 404, "{}");
      return { data: detail === null ? null : { id: "rd1", attributes: detail } };
    };
    const writes = () => calls.filter((c) => c.method !== "GET");
    return { asc, writes };
  }

  it.each([null, "404"] as const)(
    "creates the detail when the version has none (%s)",
    async (d) => {
      const { asc, writes } = client(d);
      expect(await upsertReviewDetail(asc, "v1", input)).toEqual({
        change: "created",
        passwordMissing: true,
      });
      expect(writes()).toEqual([
        {
          path: "/v1/appStoreReviewDetails",
          method: "POST",
          json: {
            data: {
              type: "appStoreReviewDetails",
              attributes: { ...input, demoAccountRequired: true },
              relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "v1" } } },
            },
          },
        },
      ]);
    }
  );

  it("patches only the managed fields and never the password", async () => {
    const { asc, writes } = client({
      notes: "old",
      demoAccountName: "reviewer@example.com",
      demoAccountPassword: "kept",
      demoAccountRequired: false,
      contactEmail: "kept@example.com",
    });
    expect(await upsertReviewDetail(asc, "v1", input)).toEqual({
      change: "updated",
      passwordMissing: false,
    });
    expect(writes()).toEqual([
      {
        path: "/v1/appStoreReviewDetails/rd1",
        method: "PATCH",
        json: {
          data: {
            type: "appStoreReviewDetails",
            id: "rd1",
            attributes: { ...input, demoAccountRequired: true },
          },
        },
      },
    ]);
  });

  it("writes nothing when App Store Connect already matches", async () => {
    const { asc, writes } = client({ ...input, notes: "the notes\n", demoAccountRequired: true });
    expect(await upsertReviewDetail(asc, "v1", input)).toEqual({
      change: "unchanged",
      passwordMissing: null,
    });
    expect(writes()).toEqual([]);
  });

  it("says when the demo password is missing", () => {
    expect(describeReviewDetail({ change: "updated", passwordMissing: true })).toMatch(
      /no demo password/
    );
    expect(describeReviewDetail({ change: "unchanged", passwordMissing: null })).toBe(
      "App Review notes and demo account unchanged."
    );
  });

  it("passes other errors through", async () => {
    const asc: AppleClient = async (path) => {
      throw new HttpError("GET", `https://x${path}`, 403, "{}");
    };
    await expect(upsertReviewDetail(asc, "v1", input)).rejects.toThrow(/403/);
  });
});
