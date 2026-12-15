/**
 * Google Play release flow (Android Publisher API v3, `edits`). One edit per
 * release: upload the bundle, put one release on a testing track, commit. Any
 * failure deletes the edit, so nothing half-done is left in the console. Play
 * never deletes an uploaded bundle, and this never tries to.
 *
 * An upload never goes straight to production. Production only ever takes a
 * build testers already have on closed testing, promoted by
 * play-production.ts (`promote_play_production.yml`).
 */
import { z } from "zod";
import { PLAY_BASE, type TokenSource } from "../store-sync/google";
import { HttpError, requestJson, type RequestOptions } from "../store-sync/http";

const PLAY_UPLOAD_BASE =
  "https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications";

/** The only tracks the scripts release to. Closed testing is `alpha`. */
export const TESTING_TRACKS = ["alpha", "internal"] as const;
export type TestingTrack = (typeof TESTING_TRACKS)[number];

export function parseTestingTrack(value: string): TestingTrack {
  if (value === "production") {
    throw new Error(
      "Refusing --track production: an upload goes to testing, and production takes the tested build with `npm run store:release:android:production` (docs/runbooks/store-release.md)"
    );
  }
  const track = TESTING_TRACKS.find((t) => t === value);
  if (!track)
    throw new Error(`--track must be one of ${TESTING_TRACKS.join(", ")} (got "${value}")`);
  return track;
}

export interface PlayClient {
  /** A call under `…/applications/{package}`. */
  call(path: string, opts?: RequestOptions): Promise<unknown>;
  /** A media upload under `…/upload/…/applications/{package}`. */
  upload(path: string, body: Uint8Array<ArrayBuffer>): Promise<unknown>;
}

export function playClient(token: TokenSource, packageName: string): PlayClient {
  const auth = async (headers: Record<string, string> = {}) => ({
    ...headers,
    Authorization: `Bearer ${await token()}`,
  });
  return {
    call: async (path, opts = {}) =>
      requestJson(`${PLAY_BASE}/${packageName}${path}`, {
        ...opts,
        headers: await auth(opts.headers),
      }),
    upload: async (path, body) =>
      requestJson(`${PLAY_UPLOAD_BASE}/${packageName}${path}`, {
        method: "POST",
        body,
        headers: await auth({ "Content-Type": "application/octet-stream" }),
        // A retried upload whose first attempt landed fails as a reused
        // versionCode, which reads as the wrong problem. Fail once, clearly.
        retries: 0,
        timeoutMs: 15 * 60_000,
      }),
  };
}

// ── Response schemas (only the fields read) ─────────────────────────────────

const editSchema = z.object({ id: z.string() }).passthrough();
const bundlesSchema = z
  .object({ bundles: z.array(z.object({ versionCode: z.number() }).passthrough()).optional() })
  .passthrough();
const releaseSchema = z
  .object({
    name: z.string().optional(),
    versionCodes: z.array(z.string()).optional(),
    status: z.string().optional(),
    userFraction: z.number().optional(),
    releaseNotes: z.array(z.object({ language: z.string(), text: z.string() })).optional(),
  })
  .passthrough();
export const trackSchema = z
  .object({ track: z.string(), releases: z.array(releaseSchema).optional() })
  .passthrough();
const tracksSchema = z.object({ tracks: z.array(trackSchema).optional() }).passthrough();
const uploadedBundleSchema = z.object({ versionCode: z.number() }).passthrough();

export type PlayTrackRelease = z.infer<typeof releaseSchema>;

// ── Edits ───────────────────────────────────────────────────────────────────

export async function openEdit(play: PlayClient): Promise<string> {
  return editSchema.parse(await play.call("/edits", { method: "POST", json: {} })).id;
}

/** Best effort: a failure here must not hide the error that caused it. */
export async function discardEdit(play: PlayClient, editId: string): Promise<void> {
  try {
    await play.call(`/edits/${editId}`, { method: "DELETE", retries: 1 });
  } catch {
    // An abandoned edit expires on its own; Play keeps only the latest one.
  }
}

/**
 * How Play took a committed edit: `sent` went to Google's review on its own;
 * `held` is saved in the console and waits for someone to send it.
 */
export type PlayReview = "sent" | "held";

/** What to do about a `held` commit, for the log and the run summary. */
export const HELD_FOR_REVIEW_NOTE =
  "Google didn't send this to review automatically (it does this after a rejection, and with managed publishing on). " +
  "Open Play Console → Publishing overview and press Send changes for review.";

/**
 * Play's 400 when an app's changes can't go to review automatically: after a
 * rejection, Google wants a person to send the next changes from the console.
 */
function mustSendForReviewByHand(err: unknown): boolean {
  return (
    err instanceof HttpError &&
    err.status === 400 &&
    err.body.includes("changesNotSentForReview to true")
  );
}

/**
 * Commit an edit. When Play refuses to send it to review automatically, commit
 * the same edit with `changesNotSentForReview=true`, so the upload or change is
 * kept, and report `held`: a person then sends it from the console. Any other
 * failure throws, and the caller discards the edit.
 */
export async function commitEdit(play: PlayClient, editId: string): Promise<PlayReview> {
  try {
    await play.call(`/edits/${editId}:commit`, { method: "POST", retries: 0 });
    return "sent";
  } catch (err) {
    if (!mustSendForReviewByHand(err)) throw err;
  }
  await play.call(`/edits/${editId}:commit?changesNotSentForReview=true`, {
    method: "POST",
    retries: 0,
  });
  return "held";
}

/** The highest versionCode Play has seen: every uploaded bundle and every track release. */
async function highestVersionCodeIn(play: PlayClient, editId: string): Promise<number> {
  const [bundles, tracks] = await Promise.all([
    play.call(`/edits/${editId}/bundles`).then((b) => bundlesSchema.parse(b ?? {})),
    play.call(`/edits/${editId}/tracks`).then((t) => tracksSchema.parse(t ?? {})),
  ]);
  const codes = [
    ...(bundles.bundles ?? []).map((b) => b.versionCode),
    ...(tracks.tracks ?? []).flatMap((t) =>
      (t.releases ?? []).flatMap((r) => (r.versionCodes ?? []).map(Number))
    ),
  ].filter(Number.isFinite);
  return codes.length ? Math.max(...codes) : 0;
}

/** The highest versionCode on Play, read in a throwaway edit. */
export async function highestPlayVersionCode(play: PlayClient): Promise<number> {
  const editId = await openEdit(play);
  try {
    return await highestVersionCodeIn(play, editId);
  } finally {
    await discardEdit(play, editId);
  }
}

/** A track's releases, read in a throwaway edit. */
export async function readTrack(play: PlayClient, track: string): Promise<PlayTrackRelease[]> {
  const editId = await openEdit(play);
  try {
    return trackSchema.parse(await play.call(`/edits/${editId}/tracks/${track}`)).releases ?? [];
  } finally {
    await discardEdit(play, editId);
  }
}

// ── Release ─────────────────────────────────────────────────────────────────

export interface PlayReleaseInput {
  track: TestingTrack;
  /** The versionCode read from the bundle itself, already checked against build.gradle. */
  versionCode: number;
  versionName: string;
  notes: string;
  /** Read only after the duplicate check passes, and never on a dry run. */
  bundle: () => Promise<Uint8Array<ArrayBuffer>>;
  dryRun: boolean;
}

export type PlayReleaseResult =
  | { kind: "dry-run"; highestExisting: number }
  | { kind: "released"; highestExisting: number; review: PlayReview };

/** The one release this puts on the track. Exported for the tests. */
export function trackBody(
  input: Pick<PlayReleaseInput, "track" | "versionCode" | "versionName" | "notes">
) {
  return {
    track: input.track,
    releases: [
      {
        name: `${input.versionCode} (${input.versionName})`,
        versionCodes: [String(input.versionCode)],
        status: "completed",
        releaseNotes: [{ language: "en-US", text: input.notes }],
      },
    ],
  };
}

/**
 * Upload the bundle and release it to a testing track, in one edit. Refuses a
 * versionCode Play already has (or one below it). On a dry run, checks that
 * and discards the edit without uploading.
 */
export async function releaseToPlay(
  play: PlayClient,
  input: PlayReleaseInput
): Promise<PlayReleaseResult> {
  const track = parseTestingTrack(input.track);
  const editId = await openEdit(play);
  let committed = false;
  try {
    const highestExisting = await highestVersionCodeIn(play, editId);
    if (input.versionCode <= highestExisting) {
      throw new Error(
        `Play already has versionCode ${highestExisting}; this bundle is ${input.versionCode}. ` +
          "Bump with `npm run native:version` and rebuild."
      );
    }
    if (input.dryRun) return { kind: "dry-run", highestExisting };

    const uploaded = uploadedBundleSchema.parse(
      await play.upload(`/edits/${editId}/bundles?uploadType=media`, await input.bundle())
    );
    if (uploaded.versionCode !== input.versionCode) {
      throw new Error(
        `Play read versionCode ${uploaded.versionCode} from the bundle; expected ${input.versionCode}`
      );
    }
    await play.call(`/edits/${editId}/tracks/${track}`, {
      method: "PUT",
      json: trackBody({ ...input, track }),
    });
    const review = await commitEdit(play, editId);
    committed = true;
    return { kind: "released", highestExisting, review };
  } finally {
    // A committed edit no longer exists; every other exit leaves nothing behind.
    if (!committed) await discardEdit(play, editId);
  }
}
