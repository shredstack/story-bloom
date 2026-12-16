import { describe, expect, it } from "vitest";
import { readVersions } from "../../lib/native-versions";
import {
  RELEASE_NOTES_PATH,
  readReleaseNotes,
  releaseNotesCheck,
  releaseNotesProblems,
} from "../release-notes";

describe("releaseNotesProblems", () => {
  it("accepts short notes in the product's name", () => {
    expect(releaseNotesProblems("You can now make a story about dinosaurs in StoryBloom.\n")).toEqual([]);
  });
  it("rejects empty, too long, and the legacy name", () => {
    expect(releaseNotesProblems("  \n")).toEqual(["is empty"]);
    expect(releaseNotesProblems("a".repeat(501))[0]).toMatch(/501 characters/);
    expect(releaseNotesProblems("Kivi got faster")[0]).toMatch(/Kivi/);
    // Any build can be promoted to production with its notes: no tester talk.
    for (const tester of ["Sandbox purchases are free.", "The first test build.", "Thanks, testers!", "Try it in TestFlight", "Our beta"]) {
      expect(releaseNotesProblems(tester)[0]).toMatch(/production users/);
    }
    expect(releaseNotesProblems("Stories now load faster, and tests of your reading are easier.")).toEqual([]);
  });
  it("counts an emoji once, as Play does", () => {
    expect(releaseNotesProblems(`${"a".repeat(499)}💪`)).toEqual([]);
  });
});

describe("releaseNotesCheck", () => {
  it("asks nothing of a branch that didn't move the build numbers", () => {
    expect(releaseNotesCheck({ buildsMoved: false, notesChanged: false, text: null })).toEqual([]);
  });
  it("fails a bump that left the notes alone", () => {
    const problems = releaseNotesCheck({
      buildsMoved: true,
      notesChanged: false,
      text: "Old notes.",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/didn't/);
  });
  it("fails a bump whose notes are missing or invalid", () => {
    expect(releaseNotesCheck({ buildsMoved: true, notesChanged: true, text: null })[0]).toMatch(
      /missing/
    );
    expect(releaseNotesCheck({ buildsMoved: true, notesChanged: true, text: "" })[0]).toMatch(
      /empty/
    );
  });
  it("passes a bump with fresh, valid notes", () => {
    expect(
      releaseNotesCheck({ buildsMoved: true, notesChanged: true, text: "Stories load faster." })
    ).toEqual([]);
  });
});

describe("the checked-in notes", () => {
  it("are valid", () => {
    expect(() => readReleaseNotes(RELEASE_NOTES_PATH)).not.toThrow();
  });
});

describe("readVersions", () => {
  const gradle = '    versionCode 14\n    versionName "1.6"\n';
  it("reads the pair", () => {
    const pbx =
      "CURRENT_PROJECT_VERSION = 16;\nMARKETING_VERSION = 1.6;\nCURRENT_PROJECT_VERSION = 16;\nMARKETING_VERSION = 1.6;";
    expect(readVersions(pbx, gradle)).toEqual({
      iosBuild: 16,
      iosMarketing: "1.6",
      androidCode: 14,
      androidName: "1.6",
    });
  });
  it("refuses build configs that disagree", () => {
    const pbx =
      "CURRENT_PROJECT_VERSION = 16;\nCURRENT_PROJECT_VERSION = 15;\nMARKETING_VERSION = 1.6;";
    expect(() => readVersions(pbx, gradle)).toThrow(/disagree/);
  });
});
