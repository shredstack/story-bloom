import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playClient, type PlayTrackRelease } from "../play";
import {
  changeProduction,
  checkProductionCountries,
  parseRolloutPercent,
  parseVersionCode,
  planProduction,
  productionCredentials,
  type ProductionAction,
} from "../play-production";

const NOTES = [{ language: "en-US", text: "Fixes a crash on launch." }];
const tested = (code: number, name = `${code} (1.7.1)`): PlayTrackRelease => ({
  name,
  versionCodes: [String(code)],
  status: "completed",
  releaseNotes: NOTES,
});
const live = (code: number): PlayTrackRelease => ({
  name: `${code} (1.7)`,
  versionCodes: [String(code)],
  status: "completed",
});
const release = (rolloutPercent = 100, versionCode?: number): ProductionAction => ({
  kind: "release",
  versionCode,
  rolloutPercent,
});

describe("parseRolloutPercent / parseVersionCode", () => {
  it("accepts whole percentages from 1 to 100 only", () => {
    expect(parseRolloutPercent("100")).toBe(100);
    expect(parseRolloutPercent("1")).toBe(1);
    for (const bad of ["0", "101", "20.5", "-5", "", "all"]) {
      expect(() => parseRolloutPercent(bad)).toThrow(/1 to 100/);
    }
  });
  it("accepts positive whole version codes only", () => {
    expect(parseVersionCode("24")).toBe(24);
    for (const bad of ["0", "1.5", "abc", ""]) expect(() => parseVersionCode(bad)).toThrow();
  });
});

describe("planProduction: promoting", () => {
  it("defaults to the one build on closed testing, at 100%, carrying its name and notes", () => {
    const plan = planProduction({ alpha: [tested(24)], production: [] }, release());
    expect(plan.versionCode).toBe(24);
    expect(plan.releases).toEqual([
      { name: "24 (1.7.1)", versionCodes: ["24"], status: "completed", releaseNotes: NOTES },
    ]);
    expect(plan.change).toMatch(/promote 24 \(1\.7\.1\).*100%/);
  });

  it("refuses a build whose notes were written for testers", () => {
    const sandbox: PlayTrackRelease = {
      ...tested(2, "2 (1.0)"),
      releaseNotes: [{ language: "en-US", text: "The first test build. Sandbox purchases are free." }],
    };
    expect(() => planProduction({ alpha: [sandbox], production: [] }, release(20))).toThrow(
      /written for testers \(en-US "Sandbox", en-US "test build"\).*native:version/
    );
  });

  it("replaces the live build at 100%", () => {
    const plan = planProduction({ alpha: [tested(24)], production: [live(20)] }, release());
    expect(plan.releases.map((r) => r.versionCodes)).toEqual([["24"]]);
  });

  it("stages a named build beside the live build, replacing an older unfinished rollout", () => {
    const stale: PlayTrackRelease = { versionCodes: ["22"], status: "halted", userFraction: 0.1 };
    const plan = planProduction(
      { alpha: [tested(24)], production: [stale, live(20)] },
      release(20, 24)
    );
    expect(plan.releases).toEqual([
      {
        name: "24 (1.7.1)",
        versionCodes: ["24"],
        status: "inProgress",
        userFraction: 0.2,
        releaseNotes: NOTES,
      },
      live(20),
    ]);
  });

  it("refuses a build that isn't released on closed testing", () => {
    expect(() => planProduction({ alpha: [tested(24)], production: [] }, release(100, 23))).toThrow(
      /23 is not released on closed testing/
    );
    const draft: PlayTrackRelease = { versionCodes: ["25"], status: "draft" };
    expect(() =>
      planProduction({ alpha: [tested(24), draft], production: [] }, release(100, 25))
    ).toThrow(/not released on closed testing/);
  });

  it("asks for a version code when closed testing doesn't have exactly one build", () => {
    expect(() => planProduction({ alpha: [], production: [] }, release())).toThrow(
      /--version-code/
    );
    expect(() =>
      planProduction({ alpha: [tested(23), tested(24)], production: [] }, release())
    ).toThrow(/--version-code/);
    expect(
      planProduction({ alpha: [tested(23), tested(24)], production: [] }, release(100, 24))
        .versionCode
    ).toBe(24);
  });

  it("refuses a build that isn't newer than production", () => {
    expect(() =>
      planProduction({ alpha: [tested(24)], production: [live(30)] }, release())
    ).toThrow(/already has versionCode 30/);
  });

  it("refuses a build already live for everyone", () => {
    expect(() =>
      planProduction({ alpha: [tested(24)], production: [tested(24)] }, release())
    ).toThrow(/already on production for everyone/);
  });

  it("omits release notes when the tested release has none", () => {
    const bare: PlayTrackRelease = {
      name: "24 (1.7.1)",
      versionCodes: ["24"],
      status: "completed",
    };
    const plan = planProduction({ alpha: [bare], production: [] }, release());
    expect(plan.releases[0]).not.toHaveProperty("releaseNotes");
  });
});

describe("planProduction: changing a rollout", () => {
  const rolling = (percent: number, status = "inProgress"): PlayTrackRelease => ({
    ...tested(24),
    status,
    userFraction: percent / 100,
  });

  it("raises a staged rollout and keeps the live build", () => {
    const plan = planProduction(
      { alpha: [tested(24)], production: [rolling(20), live(20)] },
      release(50)
    );
    expect(plan.releases).toEqual([{ ...rolling(50) }, live(20)]);
    expect(plan.change).toMatch(/raise .*20% → 50%/);
  });

  it("completes a rollout at 100%, dropping its fraction and the old build", () => {
    const plan = planProduction(
      { alpha: [tested(24)], production: [rolling(20), live(20)] },
      release(100)
    );
    expect(plan.releases).toEqual([tested(24)]);
  });

  it("resumes a halted rollout", () => {
    const plan = planProduction(
      { alpha: [tested(24)], production: [rolling(20, "halted"), live(20)] },
      release(20)
    );
    expect(plan.releases[0]).toMatchObject({ status: "inProgress", userFraction: 0.2 });
    expect(plan.change).toMatch(/resume/);
  });

  it("refuses to lower a rollout or repeat the same one", () => {
    const tracks = { alpha: [tested(24)], production: [rolling(50), live(20)] };
    expect(() => planProduction(tracks, release(20))).toThrow(/can't lower a rollout/);
    expect(() => planProduction(tracks, release(50))).toThrow(/Nothing to change/);
  });

  // A version bump merged mid-rollout replaces closed testing's release, so the
  // build rolling out on production is no longer there.
  describe("after a newer build reached closed testing", () => {
    const newer = tested(25, "25 (1.7.2)");

    it("refuses to guess with no build named, instead of promoting the newer one", () => {
      for (const status of ["inProgress", "halted"]) {
        expect(() =>
          planProduction(
            { alpha: [newer], production: [rolling(20, status), live(20)] },
            release(50)
          )
        ).toThrow(/--version-code 24 changes that rollout; --version-code 25 replaces it/);
      }
    });

    it("raises the named rollout though it has left closed testing", () => {
      const plan = planProduction(
        { alpha: [newer], production: [rolling(20), live(20)] },
        release(50, 24)
      );
      expect(plan.releases).toEqual([rolling(50), live(20)]);
      expect(plan.change).toMatch(/raise 24 \(1\.7\.1\): 20% → 50%/);
    });

    it("resumes the named halted rollout though it has left closed testing", () => {
      const plan = planProduction(
        { alpha: [newer], production: [rolling(20, "halted"), live(20)] },
        release(20, 24)
      );
      expect(plan.releases[0]).toMatchObject({ versionCodes: ["24"], status: "inProgress" });
      expect(plan.change).toMatch(/resume 24/);
    });

    it("replaces the rollout with the newer build when that one is named", () => {
      const plan = planProduction(
        { alpha: [newer], production: [rolling(20), live(20)] },
        release(20, 25)
      );
      expect(plan.releases.map((r) => [r.versionCodes, r.status])).toEqual([
        [["25"], "inProgress"],
        [["20"], "completed"],
      ]);
    });

    it("refuses a build production holds as a draft, saying where to clear it", () => {
      const draft: PlayTrackRelease = { ...tested(24), status: "draft" };
      for (const action of [release(100), release(100, 24)]) {
        expect(() =>
          planProduction({ alpha: [tested(24)], production: [live(20), draft] }, action)
        ).toThrow(/holds .* as draft\. Send or discard it/);
      }
    });

    it("refuses a named build that is live for everyone, without asking closed testing", () => {
      expect(() =>
        planProduction({ alpha: [newer], production: [live(20)] }, release(100, 20))
      ).toThrow(/20 is already on production for everyone/);
    });
  });
});

describe("productionCredentials", () => {
  it("uses the production identity whenever it is configured", () => {
    expect(productionCredentials({ production: true, read: true }, false)).toBe("production");
    expect(productionCredentials({ production: true, read: false }, true)).toBe("production");
  });

  it("lets only a dry run fall back, and only to the read-only key", () => {
    expect(productionCredentials({ production: false, read: true }, true)).toBe("read");
    expect(() => productionCredentials({ production: false, read: true }, false)).toThrow(
      /only the Promote Android to production workflow sets/
    );
    expect(() => productionCredentials({ production: false, read: false }, true)).toThrow(
      /PLAY_PRODUCTION_SA_PATH/
    );
  });
});

describe("planProduction: halting", () => {
  it("halts the rollout in progress and leaves the live build alone", () => {
    const rolling: PlayTrackRelease = { ...tested(24), status: "inProgress", userFraction: 0.2 };
    const plan = planProduction(
      { alpha: [tested(24)], production: [rolling, live(20)] },
      { kind: "halt" }
    );
    expect(plan.releases).toEqual([{ ...rolling, status: "halted" }, live(20)]);
    expect(plan.change).toMatch(/halt .* at 20%/);
  });

  it("refuses when nothing is rolling out", () => {
    expect(() =>
      planProduction({ alpha: [tested(24)], production: [live(20)] }, { kind: "halt" })
    ).toThrow(/no staged rollout to halt/);
  });
});

describe("checkProductionCountries", () => {
  const markets = ["US", "CA"];
  it("passes the catalog's markets and reports the missing ones", () => {
    expect(
      checkProductionCountries(
        { countries: [{ countryCode: "US" }, { countryCode: "CA" }] },
        markets
      )
    ).toEqual({ missing: [] });
    expect(checkProductionCountries({ countries: [{ countryCode: "US" }] }, markets)).toEqual({
      missing: ["CA"],
    });
  });
  it("refuses a country the catalog doesn't sell in, or the rest of the world", () => {
    expect(() => checkProductionCountries({ countries: [{ countryCode: "GB" }] }, markets)).toThrow(
      /GB/
    );
    expect(() =>
      checkProductionCountries({ countries: [{ countryCode: "US" }], restOfWorld: true }, markets)
    ).toThrow(/rest of the world/);
  });
});

// ── The edit flow, against a fake Play ──────────────────────────────────────

const PKG = "com.shredstack.storybloom";
const BASE = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
type Call = { method: string; url: string; body: unknown };

function fakePlay(opts: {
  alpha: PlayTrackRelease[];
  production: PlayTrackRelease[];
  countries?: string[];
}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method, url, body });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      const key = `${method} ${url}`;
      if (key === `POST ${BASE}/edits`) return json({ id: "e1" });
      if (key === `GET ${BASE}/edits/e1/tracks/alpha`)
        return json({ track: "alpha", releases: opts.alpha });
      if (key === `GET ${BASE}/edits/e1/tracks/production`)
        return json({ track: "production", releases: opts.production });
      if (key === `GET ${BASE}/edits/e1/countryAvailability/production`)
        return json({
          countries: (opts.countries ?? ["CA", "US"]).map((countryCode) => ({ countryCode })),
        });
      if (key === `PUT ${BASE}/edits/e1/tracks/production`) return json(body);
      if (key === `POST ${BASE}/edits/e1:commit`) return json({ id: "e1" });
      if (key === `DELETE ${BASE}/edits/e1`) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ error: `unrouted ${key}` }), { status: 404 });
    })
  );
  return { calls, play: playClient(async () => "token", PKG) };
}
const writes = (calls: Call[]) =>
  calls.filter((c) => c.method === "PUT" || c.url.endsWith(":commit"));
const deleted = (calls: Call[]) => calls.some((c) => c.method === "DELETE");
const opts = { dryRun: false, markets: ["US", "CA"] };

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("changeProduction", () => {
  it("writes the planned production track and commits", async () => {
    const { calls, play } = fakePlay({ alpha: [tested(24)], production: [] });
    const result = await changeProduction(play, release(), opts);
    expect(result.dryRun).toBe(false);
    expect(result.review).toBe("sent");
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.body).toEqual({ track: "production", releases: result.plan.releases });
    expect(calls.at(-1)?.url).toBe(`${BASE}/edits/e1:commit`);
    expect(deleted(calls)).toBe(false);
  });

  it("dry run plans, writes nothing, and discards the edit", async () => {
    const { calls, play } = fakePlay({ alpha: [tested(24)], production: [] });
    const result = await changeProduction(play, release(), { ...opts, dryRun: true });
    expect(result).toMatchObject({ dryRun: true, plan: { versionCode: 24 } });
    expect(writes(calls)).toEqual([]);
    expect(deleted(calls)).toBe(true);
  });

  it("a refusal writes nothing and discards the edit", async () => {
    const { calls, play } = fakePlay({ alpha: [tested(24)], production: [live(30)] });
    await expect(changeProduction(play, release(), opts)).rejects.toThrow(
      /already has versionCode 30/
    );
    expect(writes(calls)).toEqual([]);
    expect(deleted(calls)).toBe(true);
  });

  it("refuses production countries outside the catalog before writing", async () => {
    const { calls, play } = fakePlay({
      alpha: [tested(24)],
      production: [],
      countries: ["US", "GB"],
    });
    await expect(changeProduction(play, release(), opts)).rejects.toThrow(/GB/);
    expect(writes(calls)).toEqual([]);
    expect(deleted(calls)).toBe(true);
  });
});
