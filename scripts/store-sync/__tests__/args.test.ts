import { describe, expect, it } from "vitest";
import { parseArgs, parseRequire } from "../args";
import { hasBlockers, missingRequiredCredentials } from "../plan";

describe("parseRequire", () => {
  it("requires nothing unless asked, so a local run can skip a console", () => {
    expect(parseRequire(undefined)).toEqual([]);
  });

  it("expands all to every console", () => {
    expect(parseRequire("all")).toEqual(["apple", "google", "revenuecat"]);
  });

  it("takes a list, in console order", () => {
    expect(parseRequire("revenuecat, google")).toEqual(["google", "revenuecat"]);
  });

  it("refuses a console it doesn't know, rather than requiring nothing", () => {
    expect(() => parseRequire("apple,play")).toThrow(/play/);
  });
});

describe("parseArgs", () => {
  it("reads the CI plan's flags", () => {
    expect(
      parseArgs([
        "--keys",
        "read",
        "--require",
        "all",
        "--fail-on",
        "blockers",
        "--markdown",
        "p.md",
      ])
    ).toMatchObject({
      keys: "read",
      require: ["apple", "google", "revenuecat"],
      failOn: "blockers",
      markdown: "p.md",
      apply: false,
    });
  });

  it("refuses --require without a value", () => {
    expect(() => parseArgs(["--require", "--yes"])).toThrow(/--require needs a value/);
  });

  it("refuses an unknown --only", () => {
    expect(() => parseArgs(["--only", "play"])).toThrow(/--only/);
  });
});

describe("missingRequiredCredentials", () => {
  it("is a read blocker that names the missing variables", () => {
    const step = missingRequiredCredentials("google", ["GOOGLE_PLAY_READ_SA_JSON"]);
    expect(step).toMatchObject({ console: "google", status: "blocker", target: "read" });
    expect(step.message).toContain("GOOGLE_PLAY_READ_SA_JSON");
    expect(hasBlockers([step])).toBe(true);
  });
});
