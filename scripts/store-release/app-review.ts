/**
 * App Store "App Review Information": the reviewer notes and demo account on
 * the editable App Store version. The notes are one checked-in file, so what
 * Apple's reviewer reads is reviewed in a PR like any other change, and CI
 * writes it on every release instead of someone retyping it in the console.
 *
 * Only `notes`, `demoAccountName` and `demoAccountRequired` are managed. The
 * demo password and the contact name, phone and email stay in App Store
 * Connect: a password never goes in git, and Apple copies all of them forward
 * to each new version.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { AppleClient } from "../store-sync/apple";
import { HttpError } from "../store-sync/http";

export const APP_REVIEW_NOTES_PATH = "store-assets/app-review/notes.txt";

/** App Store Connect's limit on the App Review notes field. */
export const APP_REVIEW_NOTES_MAX_CHARS = 4000;

/**
 * The demo account App Review signs in with: APP_REVIEW_DEMO_ACCOUNT, from
 * `.env.local` or the environment. Never a literal in the repo (it's public).
 */
export function demoAccountName(
  env: Record<string, string | undefined> = process.env
): string | null {
  const name = env.APP_REVIEW_DEMO_ACCOUNT?.trim();
  return name ? name : null;
}

/** Every reason the notes can't ship; empty when they are fine. */
export function appReviewNotesProblems(text: string): string[] {
  const notes = text.trim();
  const problems: string[] = [];
  if (!notes) problems.push("is empty");
  const length = [...notes].length;
  if (length > APP_REVIEW_NOTES_MAX_CHARS) {
    problems.push(
      `is ${length} characters; App Store Connect allows ${APP_REVIEW_NOTES_MAX_CHARS}`
    );
  }
  if (/\bkivi/i.test(notes)) {
    problems.push('says "Kivi"; the product is StoryBloom (BRAND.productName)');
  }
  if (/\bTODO\b/.test(notes)) {
    problems.push("still has a TODO: fill it in before it reaches Apple");
  }
  // The demo password lives in App Store Connect's own field, never in git.
  if (/password\s*[:=]/i.test(notes)) {
    problems.push(
      "looks like it contains a password; put it in App Store Connect's password field"
    );
  }
  return problems;
}

/** The trimmed notes from `path`, or a thrown error naming each problem. */
export function readAppReviewNotes(path: string = APP_REVIEW_NOTES_PATH): string {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`App Review notes not found at ${path}`);
  }
  const problems = appReviewNotesProblems(text);
  if (problems.length > 0) {
    throw new Error(`App Review notes (${path}) ${problems.join("; ")}`);
  }
  return text.trim();
}

const reviewDetailSchema = z.object({
  data: z
    .object({
      id: z.string(),
      attributes: z
        .object({
          notes: z.string().nullable().optional(),
          demoAccountName: z.string().nullable().optional(),
          demoAccountPassword: z.string().nullable().optional(),
          demoAccountRequired: z.boolean().nullable().optional(),
        })
        .passthrough(),
    })
    .nullable(),
});

export interface ReviewDetailInput {
  notes: string;
  demoAccountName: string;
}

export interface ReviewDetailResult {
  change: "created" | "updated" | "unchanged";
  /**
   * Apple has no demo password on file, so the reviewer can't sign in. Null
   * when the API doesn't say (it may not return the password).
   */
  passwordMissing: boolean | null;
}

/** The version's review detail, or null when it has none yet. */
async function currentReviewDetail(asc: AppleClient, versionId: string) {
  try {
    return reviewDetailSchema.parse(
      await asc(`/v1/appStoreVersions/${versionId}/appStoreReviewDetail`)
    ).data;
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return null;
    throw err;
  }
}

/**
 * Set the App Store version's review notes and demo account name, creating the
 * review detail when the version has none. Leaves every other field (the
 * password, the contact) as App Store Connect has it.
 */
export async function upsertReviewDetail(
  asc: AppleClient,
  versionId: string,
  input: ReviewDetailInput
): Promise<ReviewDetailResult> {
  const attributes = {
    notes: input.notes,
    demoAccountName: input.demoAccountName,
    demoAccountRequired: true,
  };
  const existing = await currentReviewDetail(asc, versionId);
  if (!existing) {
    await asc(`/v1/appStoreReviewDetails`, {
      method: "POST",
      json: {
        data: {
          type: "appStoreReviewDetails",
          attributes,
          relationships: {
            appStoreVersion: { data: { type: "appStoreVersions", id: versionId } },
          },
        },
      },
    });
    return { change: "created", passwordMissing: true };
  }

  const current = existing.attributes;
  const password = current.demoAccountPassword;
  const passwordMissing = password === undefined ? null : !password;
  const same =
    (current.notes ?? "").trim() === input.notes &&
    current.demoAccountName === input.demoAccountName &&
    current.demoAccountRequired === true;
  if (same) return { change: "unchanged", passwordMissing };

  await asc(`/v1/appStoreReviewDetails/${existing.id}`, {
    method: "PATCH",
    json: { data: { type: "appStoreReviewDetails", id: existing.id, attributes } },
  });
  return { change: "updated", passwordMissing };
}

/** One line for the log and the run summary. */
export function describeReviewDetail(result: ReviewDetailResult): string {
  const base = `App Review notes and demo account ${result.change}.`;
  return result.passwordMissing
    ? `${base} App Store Connect has no demo password yet: add it under App Review Information before submitting.`
    : base;
}
