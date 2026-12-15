import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitEdit,
  parseTestingTrack,
  playClient,
  releaseToPlay,
  type PlayReleaseInput,
} from "../play";

const PKG = "com.shredstack.storybloom";
const BASE = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
const UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PKG}`;

type Call = { method: string; url: string; body: unknown };

/**
 * A fake Play: routes by "METHOD url", records every call. `failAt` makes one
 * route answer 400 so each step's failure path can be checked.
 */
function fakePlay(opts: {
  bundles?: number[];
  trackCodes?: string[];
  uploadedCode?: number;
  failAt?: string;
  /** Play's answer to a plain commit; the held commit (`?changesNotSentForReview=true`) then succeeds. */
  commitRefusal?: string;
  /** Fail the held commit too. */
  failHeldCommit?: boolean;
}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url, body });
    const key = `${method} ${url}`;
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (opts.failAt && key.startsWith(opts.failAt))
      return json(400, { error: { message: "nope" } });
    if (key === `POST ${BASE}/edits`) return json(200, { id: "e1" });
    if (key === `GET ${BASE}/edits/e1/bundles`)
      return json(200, { bundles: (opts.bundles ?? []).map((versionCode) => ({ versionCode })) });
    if (key === `GET ${BASE}/edits/e1/tracks`)
      return json(200, {
        tracks: [
          {
            track: "alpha",
            releases: [{ versionCodes: opts.trackCodes ?? [], status: "completed" }],
          },
        ],
      });
    if (key === `POST ${UPLOAD}/edits/e1/bundles?uploadType=media`)
      return json(200, { versionCode: opts.uploadedCode ?? 15 });
    if (key === `PUT ${BASE}/edits/e1/tracks/alpha`) return json(200, body);
    if (key === `POST ${BASE}/edits/e1:commit` && opts.commitRefusal)
      return json(400, { error: { code: 400, message: opts.commitRefusal } });
    if (key === `POST ${BASE}/edits/e1:commit`) return json(200, { id: "e1" });
    if (key === `POST ${BASE}/edits/e1:commit?changesNotSentForReview=true`)
      return opts.failHeldCommit ? json(500, { error: "down" }) : json(200, { id: "e1" });
    if (key === `DELETE ${BASE}/edits/e1`) return new Response(null, { status: 204 });
    return json(404, { error: `unrouted ${key}` });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, play: playClient(async () => "token", PKG) };
}

const input = (over: Partial<PlayReleaseInput> = {}): PlayReleaseInput => ({
  track: "alpha",
  versionCode: 15,
  versionName: "1.6",
  notes: "You can now snap a meal.",
  bundle: async () => new Uint8Array([1, 2, 3]),
  dryRun: false,
  ...over,
});

const deleted = (calls: Call[]) =>
  calls.some((c) => c.method === "DELETE" && c.url === `${BASE}/edits/e1`);

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("parseTestingTrack", () => {
  it("refuses production with the reason", () => {
    expect(() => parseTestingTrack("production")).toThrow(/store:release:android:production/);
  });
  it("refuses an unknown track and accepts the testing tracks", () => {
    expect(() => parseTestingTrack("beta")).toThrow(/alpha, internal/);
    expect(parseTestingTrack("alpha")).toBe("alpha");
    expect(parseTestingTrack("internal")).toBe("internal");
  });
});

describe("releaseToPlay", () => {
  it("uploads, puts exactly one release with the notes on the track, and commits", async () => {
    const { calls, play } = fakePlay({ bundles: [13, 14], trackCodes: ["14"] });
    const result = await releaseToPlay(play, input());
    expect(result).toEqual({ kind: "released", highestExisting: 14, review: "sent" });

    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toEqual({
      track: "alpha",
      releases: [
        {
          name: "15 (1.6)",
          versionCodes: ["15"],
          status: "completed",
          releaseNotes: [{ language: "en-US", text: "You can now snap a meal." }],
        },
      ],
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain(`POST ${BASE}/edits/e1:commit`);
    expect(deleted(calls)).toBe(false);
  });

  it("refuses a production track before touching Play", async () => {
    const { calls, play } = fakePlay({});
    // The type allows only testing tracks; a caller that casts still gets refused.
    await expect(
      releaseToPlay(play, input({ track: "production" as unknown as "alpha" }))
    ).rejects.toThrow(/production/);
    expect(calls).toHaveLength(0);
  });

  it("refuses a versionCode Play already has, deletes the edit, and never reads the bundle", async () => {
    const { calls, play } = fakePlay({ bundles: [15] });
    const bundle = vi.fn(async () => new Uint8Array([1]));
    await expect(releaseToPlay(play, input({ bundle }))).rejects.toThrow(
      /already has versionCode 15/
    );
    expect(bundle).not.toHaveBeenCalled();
    expect(deleted(calls)).toBe(true);
  });

  it("counts track releases as well as bundles when finding the highest code", async () => {
    const { play } = fakePlay({ bundles: [10], trackCodes: ["20"] });
    await expect(releaseToPlay(play, input())).rejects.toThrow(/already has versionCode 20/);
  });

  it("refuses when Play reads a different versionCode from the bundle", async () => {
    const { calls, play } = fakePlay({ bundles: [14], uploadedCode: 16 });
    await expect(releaseToPlay(play, input())).rejects.toThrow(/read versionCode 16/);
    expect(deleted(calls)).toBe(true);
  });

  it("dry run checks Play, uploads nothing, and discards the edit", async () => {
    const { calls, play } = fakePlay({ bundles: [14] });
    const bundle = vi.fn(async () => new Uint8Array([1]));
    expect(await releaseToPlay(play, input({ dryRun: true, bundle }))).toEqual({
      kind: "dry-run",
      highestExisting: 14,
    });
    expect(bundle).not.toHaveBeenCalled();
    expect(calls.some((c) => c.url.startsWith(UPLOAD))).toBe(false);
    expect(deleted(calls)).toBe(true);
  });

  it.each([
    ["listing bundles", `GET ${BASE}/edits/e1/bundles`],
    ["the upload", `POST ${UPLOAD}/edits/e1/bundles`],
    ["the track update", `PUT ${BASE}/edits/e1/tracks/alpha`],
    ["the commit", `POST ${BASE}/edits/e1:commit`],
  ])("deletes the edit when %s fails", async (_step, failAt) => {
    const { calls, play } = fakePlay({ bundles: [14], failAt });
    await expect(releaseToPlay(play, input())).rejects.toThrow(/400/);
    expect(deleted(calls)).toBe(true);
  });
});

// Play's wording, verbatim from the 2026-12-08 release run after a rejection.
const MUST_SEND_BY_HAND =
  "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true. Once committed, the changes in this edit can be sent for review from the Google Play Console UI.";

describe("commitEdit", () => {
  const commits = (calls: Call[]) =>
    calls.filter((c) => c.url.includes(":commit")).map((c) => c.url.replace(BASE, ""));

  it("commits once and reports sent when Play takes it", async () => {
    const { calls, play } = fakePlay({});
    expect(await commitEdit(play, "e1")).toBe("sent");
    expect(commits(calls)).toEqual(["/edits/e1:commit"]);
  });

  it("re-commits the same edit held for review when Play won't send it automatically", async () => {
    const { calls, play } = fakePlay({ commitRefusal: MUST_SEND_BY_HAND });
    expect(await commitEdit(play, "e1")).toBe("held");
    expect(commits(calls)).toEqual([
      "/edits/e1:commit",
      "/edits/e1:commit?changesNotSentForReview=true",
    ]);
  });

  it("throws any other 400 without a second commit", async () => {
    const { calls, play } = fakePlay({ commitRefusal: "APK specifies a version code too low" });
    await expect(commitEdit(play, "e1")).rejects.toThrow(/version code too low/);
    expect(commits(calls)).toEqual(["/edits/e1:commit"]);
  });
});

describe("releaseToPlay after a rejection", () => {
  it("keeps the upload, held for review, and leaves the edit committed", async () => {
    const { calls, play } = fakePlay({ bundles: [14], commitRefusal: MUST_SEND_BY_HAND });
    expect(await releaseToPlay(play, input())).toEqual({
      kind: "released",
      highestExisting: 14,
      review: "held",
    });
    expect(deleted(calls)).toBe(false);
  });

  it("deletes the edit when the held commit fails too", async () => {
    const { calls, play } = fakePlay({
      bundles: [14],
      commitRefusal: MUST_SEND_BY_HAND,
      failHeldCommit: true,
    });
    await expect(releaseToPlay(play, input())).rejects.toThrow(/500/);
    expect(deleted(calls)).toBe(true);
  });
});
