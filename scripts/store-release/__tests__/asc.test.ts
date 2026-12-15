import { describe, expect, it, vi } from "vitest";
import type { AppleClient } from "../../store-sync/apple";
import {
  addBuildToGroup,
  hasBuildOrHigher,
  prepareAppStoreVersion,
  upsertWhatToTest,
  waitForListedBuild,
  waitForProcessedBuild,
  type AscBuild,
} from "../asc";

const build = (version: string, processingState?: string): AscBuild => ({
  id: `b${version}`,
  attributes: { version, processingState },
});

/** A fake client that answers each `GET /v1/builds` from `polls` in turn. */
function pollingClient(polls: AscBuild[][]): { asc: AppleClient; calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  const asc: AppleClient = async (path) => {
    calls.push(path);
    const data = polls[Math.min(i, polls.length - 1)] ?? [];
    i++;
    return { data };
  };
  return { asc, calls };
}

/** A clock the fake sleep advances, so the timeout is testable without waiting. */
function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe("hasBuildOrHigher", () => {
  it("compares build numbers as numbers", () => {
    expect(hasBuildOrHigher([build("9")], 16)).toBe(false);
    expect(hasBuildOrHigher([build("16")], 16)).toBe(true);
    expect(hasBuildOrHigher([build("100")], 16)).toBe(true);
    expect(hasBuildOrHigher([], 16)).toBe(false);
  });
});

describe("waitForProcessedBuild", () => {
  const opts = { timeoutMs: 60_000, intervalMs: 10_000 };

  it("waits through not-listed and PROCESSING until VALID", async () => {
    const { asc, calls } = pollingClient([
      [],
      [build("16", "PROCESSING")],
      [build("15", "VALID"), build("16", "VALID")],
    ]);
    const waits: string[] = [];
    const found = await waitForProcessedBuild(asc, "app1", "1.6", 16, {
      ...opts,
      ...fakeClock(),
      onWait: (s) => waits.push(s),
    });
    expect(found.id).toBe("b16");
    expect(waits).toEqual(["NOT_LISTED_YET", "PROCESSING"]);
    expect(calls[0]).toContain("filter[preReleaseVersion.version]=1.6");
  });

  it.each(["FAILED", "INVALID"])("stops on %s", async (state) => {
    const { asc } = pollingClient([[build("16", state)]]);
    await expect(
      waitForProcessedBuild(asc, "app1", "1.6", 16, { ...opts, ...fakeClock() })
    ).rejects.toThrow(new RegExp(`marked 1.6 \\(16\\) ${state}`));
  });

  it("gives up at the timeout, naming the last state", async () => {
    const { asc, calls } = pollingClient([[build("16", "PROCESSING")]]);
    await expect(
      waitForProcessedBuild(asc, "app1", "1.6", 16, { ...opts, ...fakeClock() })
    ).rejects.toThrow(/still PROCESSING after 1 minutes/);
    // Polls at 0, 10 … 60 s: one last look at the deadline, then stop.
    expect(calls.length).toBe(7);
  });
});

describe("waitForListedBuild", () => {
  const opts = { timeoutMs: 60_000, intervalMs: 10_000 };

  it("is true once the exact build is listed, in any state", async () => {
    const { asc, calls } = pollingClient([[build("15", "VALID")], [build("16", "PROCESSING")]]);
    await expect(
      waitForListedBuild(asc, "app1", "1.6", 16, { ...opts, ...fakeClock() })
    ).resolves.toBe(true);
    expect(calls.length).toBe(2);
  });

  it("counts a FAILED build as listed: re-uploading it would be refused", async () => {
    const { asc } = pollingClient([[build("16", "FAILED")]]);
    await expect(
      waitForListedBuild(asc, "app1", "1.6", 16, { ...opts, ...fakeClock() })
    ).resolves.toBe(true);
  });

  it("is false at the timeout when only other builds are listed", async () => {
    const { asc, calls } = pollingClient([[build("15", "VALID"), build("17", "VALID")]]);
    await expect(
      waitForListedBuild(asc, "app1", "1.6", 16, { ...opts, ...fakeClock() })
    ).resolves.toBe(false);
    expect(calls.length).toBe(7);
  });
});

describe("upsertWhatToTest", () => {
  it("updates the existing en-US localization", async () => {
    const asc = vi.fn<AppleClient>(async (path) =>
      path.includes("/betaBuildLocalizations?")
        ? { data: [{ id: "l1", attributes: { locale: "en-US" } }] }
        : null
    );
    expect(await upsertWhatToTest(asc, "b16", "You can snap a meal.")).toBe("updated");
    expect(asc).toHaveBeenLastCalledWith("/v1/betaBuildLocalizations/l1", {
      method: "PATCH",
      json: {
        data: {
          type: "betaBuildLocalizations",
          id: "l1",
          attributes: { whatsNew: "You can snap a meal." },
        },
      },
    });
  });

  it("creates en-US when only another locale exists", async () => {
    const asc = vi.fn<AppleClient>(async (path) =>
      path.includes("/betaBuildLocalizations?")
        ? { data: [{ id: "l2", attributes: { locale: "fr-FR" } }] }
        : null
    );
    expect(await upsertWhatToTest(asc, "b16", "Notes")).toBe("created");
    const [path, opts] = asc.mock.calls.at(-1) ?? [];
    expect(path).toBe("/v1/betaBuildLocalizations");
    expect(opts).toMatchObject({
      method: "POST",
      json: {
        data: {
          attributes: { locale: "en-US", whatsNew: "Notes" },
          relationships: { build: { data: { type: "builds", id: "b16" } } },
        },
      },
    });
  });
});

describe("addBuildToGroup", () => {
  it("adds the build and reports an external group", async () => {
    const asc = vi.fn<AppleClient>(async (path) =>
      path.startsWith("/v1/betaGroups?")
        ? { data: [{ id: "g1", attributes: { name: "Beta testers", isInternalGroup: false } }] }
        : null
    );
    expect(await addBuildToGroup(asc, "app1", "b16", "Beta testers")).toEqual({ external: true });
    expect(asc).toHaveBeenLastCalledWith("/v1/betaGroups/g1/relationships/builds", {
      method: "POST",
      json: { data: [{ type: "builds", id: "b16" }] },
    });
  });

  it("refuses a group that doesn't exist", async () => {
    const asc = vi.fn<AppleClient>(async () => ({ data: [] }));
    await expect(addBuildToGroup(asc, "app1", "b16", "Nobody")).rejects.toThrow(
      /No TestFlight group/
    );
  });
});

describe("prepareAppStoreVersion", () => {
  type Call = { path: string; method: string; json?: unknown };
  /** Answers the version list and localizations; records every call. */
  function versionClient(
    versions: { id: string; versionString: string; appStoreState: string }[],
    localizations: { id: string; locale: string; whatsNew: string | null }[] = []
  ) {
    const calls: Call[] = [];
    const asc: AppleClient = async (path, opts = {}) => {
      calls.push({ path, method: opts.method ?? "GET", json: opts.json });
      if (path.includes("/appStoreVersions?"))
        return {
          data: versions.map(({ id, ...attributes }) => ({ id, attributes })),
        };
      if (path.includes("/appStoreVersionLocalizations?"))
        return { data: localizations.map(({ id, ...attributes }) => ({ id, attributes })) };
      if (path === "/v1/appStoreVersions") return { data: { id: "new-version" } };
      return {};
    };
    const writes = () => calls.filter((c) => c.method !== "GET");
    return { asc, calls, writes };
  }

  it("renumbers an unreleased first version, attaches the build, and skips What's New", async () => {
    const { asc, writes } = versionClient([
      { id: "v1", versionString: "1.0", appStoreState: "PREPARE_FOR_SUBMISSION" },
    ]);
    const result = await prepareAppStoreVersion(asc, "app1", "1.6", "b19", "notes");
    expect(result).toEqual({
      outcome: "prepared",
      version: "1.6",
      versionId: "v1",
      versionChange: "renumbered from 1.0",
      whatsNewLocales: null,
    });
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "PATCH /v1/appStoreVersions/v1",
      "PATCH /v1/appStoreVersions/v1/relationships/build",
    ]);
    expect(writes()[1]?.json).toEqual({ data: { type: "builds", id: "b19" } });
  });

  it("creates the update's version and sets only the stale What's New", async () => {
    const { asc, writes } = versionClient(
      [{ id: "v6", versionString: "1.6", appStoreState: "READY_FOR_SALE" }],
      [
        { id: "l-us", locale: "en-US", whatsNew: null },
        { id: "l-ca", locale: "en-CA", whatsNew: "notes" },
      ]
    );
    const result = await prepareAppStoreVersion(asc, "app1", "1.7", "b20", "notes");
    expect(result).toMatchObject({
      versionId: "new-version",
      versionChange: "created",
      whatsNewLocales: ["en-US", "en-CA"],
    });
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /v1/appStoreVersions",
      "PATCH /v1/appStoreVersions/new-version/relationships/build",
      "PATCH /v1/appStoreVersionLocalizations/l-us",
    ]);
  });

  it("never touches a version that is with Apple", async () => {
    const { asc, writes } = versionClient([
      { id: "v6", versionString: "1.6", appStoreState: "WAITING_FOR_REVIEW" },
    ]);
    const result = await prepareAppStoreVersion(asc, "app1", "1.6", "b20", "notes");
    expect(result).toEqual({ outcome: "left alone", reason: "1.6 is WAITING_FOR_REVIEW" });
    expect(writes()).toEqual([]);
  });
});
