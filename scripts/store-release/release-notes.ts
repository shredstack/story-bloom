/**
 * The store release notes: one checked-in file, sent to Play as the release's
 * `en-US` note and to TestFlight as the build's "What to Test". The branch that
 * bumps the build numbers edits it (`npm run native:version -- --check` enforces
 * that); this module is the one validator every consumer uses.
 */
import { readFileSync } from "node:fs";

export const RELEASE_NOTES_PATH = "store-assets/release-notes/en-US.txt";

/** Play's per-language limit. TestFlight allows 4,000, so Play's is the binding one. */
export const RELEASE_NOTES_MAX_CHARS = 500;

/**
 * Wording only a tester should read. Play's production promotion takes a closed
 * testing build *with its notes* (play-production.ts), so any build's notes can
 * reach the public unchanged: write them for families, not testers.
 */
const TESTER_ONLY_WORDING: readonly RegExp[] = [
  /\bsandbox\b/i,
  /\btest(?:ing)? build\b/i,
  /\btestflight\b/i,
  /\btesters?\b/i,
  /\bbeta\b/i,
];

/** The tester-only phrases `text` contains, as written; empty when it has none. */
export function testerOnlyWording(text: string): string[] {
  return TESTER_ONLY_WORDING.flatMap((pattern) => {
    const match = pattern.exec(text);
    return match ? [match[0]] : [];
  });
}

/** Every reason the notes can't ship; empty when they are fine. */
export function releaseNotesProblems(text: string): string[] {
  const notes = text.trim();
  const problems: string[] = [];
  if (!notes) problems.push("is empty");
  // Count code points, not UTF-16 units, so an emoji counts once (as Play does).
  const length = [...notes].length;
  if (length > RELEASE_NOTES_MAX_CHARS) {
    problems.push(`is ${length} characters; Play allows ${RELEASE_NOTES_MAX_CHARS}`);
  }
  if (/\bkivi/i.test(notes)) {
    problems.push('says "Kivi"; the product is StoryBloom (BRAND.productName)');
  }
  const tester = testerOnlyWording(notes);
  if (tester.length > 0) {
    problems.push(
      `says ${tester.map((t) => `"${t}"`).join(", ")}: these notes go to Play production users unchanged when the build is promoted, so write them for families`
    );
  }
  return problems;
}

/**
 * `native:version --check`'s rule: a branch that moves a build number also
 * rewrites the notes, and they must be valid. `text` is null when the file is
 * missing. Empty when the branch is fine.
 */
export function releaseNotesCheck(input: {
  buildsMoved: boolean;
  notesChanged: boolean;
  text: string | null;
}): string[] {
  if (!input.buildsMoved) return [];
  if (input.text === null) return [`${RELEASE_NOTES_PATH} is missing`];
  const problems = releaseNotesProblems(input.text).map((p) => `${RELEASE_NOTES_PATH} ${p}`);
  if (!input.notesChanged) {
    problems.unshift(
      `the build numbers moved but ${RELEASE_NOTES_PATH} didn't: write what this build changes`
    );
  }
  return problems;
}

/** The trimmed notes from `path`, or a thrown error naming each problem. */
export function readReleaseNotes(path: string = RELEASE_NOTES_PATH): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`Release notes not found at ${path}`);
  }
  const problems = releaseNotesProblems(text);
  if (problems.length > 0) {
    throw new Error(`Release notes (${path}) ${problems.join("; ")}`);
  }
  return text.trim();
}
