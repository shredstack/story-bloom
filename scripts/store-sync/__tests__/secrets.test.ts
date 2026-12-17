import { afterEach, describe, expect, it, vi } from "vitest";
import { applyRevenueCatAction, rcIdsFrom, type RevenueCatClient } from "../revenuecat";
import { MissingCredentials, vercelCredentials } from "../credentials";
import {
  SECRET_VARS,
  isProductionKey,
  planEnv,
  prefix,
  probeLiveWebhook,
  recoveryAdvice,
  type WantedVar,
} from "../secrets";
import {
  createEnv,
  listEnv,
  productionRedeployBlocker,
  readPublicValue,
  updateEnv,
  vercelClient,
  waitUntilLive,
  type VercelClient,
  type VercelEnvVar,
} from "../vercel";

const IOS = "appl_0123456789abcdefghijklmnopq";
const ANDROID = "goog_0123456789abcdefghijklmnopq";

const wanted = (over: Partial<Record<"ios" | "android", string | null>> = {}): WantedVar[] => [
  { key: SECRET_VARS.webhookSecret, kind: "secret", available: true },
  { key: SECRET_VARS.iosKey, kind: "public", value: over.ios === undefined ? IOS : over.ios },
  {
    key: SECRET_VARS.androidKey,
    kind: "public",
    value: over.android === undefined ? ANDROID : over.android,
  },
  {
    key: SECRET_VARS.secretKey,
    kind: "secret",
    available: false,
    unavailable: "REVENUECAT_SECRET_KEY_PATH is unset: left as it is",
  },
];

const envVar = (key: string, over: Partial<VercelEnvVar> = {}): VercelEnvVar => ({
  id: `id-${key}`,
  key,
  type: "encrypted",
  target: ["production", "preview"],
  ...over,
});

const byKey = (steps: ReturnType<typeof planEnv>, key: string) => steps.find((s) => s.key === key);

describe("planEnv", () => {
  it("creates what production lacks and skips a secret it has no value for", () => {
    const steps = planEnv(wanted(), [], new Map());
    expect(steps.map((s) => [s.key, s.action])).toEqual([
      [SECRET_VARS.webhookSecret, "create"],
      [SECRET_VARS.iosKey, "create"],
      [SECRET_VARS.androidKey, "create"],
      [SECRET_VARS.secretKey, "skip"],
    ]);
  });

  it("always replaces an existing secret, by the production variable's id", () => {
    const steps = planEnv(
      wanted(),
      [envVar(SECRET_VARS.webhookSecret, { type: "sensitive", target: ["production"] })],
      new Map()
    );
    expect(byKey(steps, SECRET_VARS.webhookSecret)).toMatchObject({
      action: "update",
      envId: `id-${SECRET_VARS.webhookSecret}`,
    });
  });

  it("blocks a secret whose variable also reaches preview builds", () => {
    const steps = planEnv(
      wanted(),
      [envVar(SECRET_VARS.webhookSecret, { type: "sensitive" })],
      new Map()
    );
    expect(byKey(steps, SECRET_VARS.webhookSecret)).toMatchObject({ action: "blocked" });
    expect(byKey(steps, SECRET_VARS.webhookSecret)?.note).toContain("also targets preview");
  });

  it("blocks a secret whose variable isn't sensitive", () => {
    const steps = planEnv(
      wanted(),
      [envVar(SECRET_VARS.webhookSecret, { type: "encrypted", target: ["production"] })],
      new Map()
    );
    expect(byKey(steps, SECRET_VARS.webhookSecret)?.note).toContain("is encrypted, not sensitive");
  });

  it("ignores a variable that only targets preview", () => {
    const steps = planEnv(
      wanted(),
      [envVar(SECRET_VARS.iosKey, { target: ["preview"] })],
      new Map([[`id-${SECRET_VARS.iosKey}`, IOS]])
    );
    expect(byKey(steps, SECRET_VARS.iosKey)?.action).toBe("create");
  });

  it("leaves a public key that matches RevenueCat and updates one that differs", () => {
    const ios = envVar(SECRET_VARS.iosKey);
    const android = envVar(SECRET_VARS.androidKey);
    const steps = planEnv(
      wanted(),
      [ios, android],
      new Map([
        [ios.id, IOS],
        [android.id, "goog_stale"],
      ])
    );
    expect(byKey(steps, SECRET_VARS.iosKey)?.action).toBe("unchanged");
    expect(byKey(steps, SECRET_VARS.androidKey)).toMatchObject({
      action: "update",
      envId: android.id,
      note: "differs (goog_…) → goog_…",
    });
  });

  it("rewrites a sensitive public key, since its value can't be read", () => {
    const steps = planEnv(wanted(), [envVar(SECRET_VARS.iosKey, { type: "sensitive" })], new Map());
    expect(byKey(steps, SECRET_VARS.iosKey)).toMatchObject({ action: "update" });
    expect(byKey(steps, SECRET_VARS.iosKey)?.note).toContain("can't be compared");
  });

  it("shows the type and targets an update keeps", () => {
    const steps = planEnv(wanted(), [envVar(SECRET_VARS.iosKey)], new Map());
    expect(byKey(steps, SECRET_VARS.iosKey)?.scope).toBe("encrypted; production, preview");
    expect(byKey(steps, SECRET_VARS.androidKey)?.scope).toBeUndefined();
  });

  it("skips a public key RevenueCat doesn't have", () => {
    const steps = planEnv(wanted({ android: null }), [], new Map());
    expect(byKey(steps, SECRET_VARS.androidKey)?.action).toBe("skip");
  });

  it("never puts more than a key's five-character prefix in a note", () => {
    const notes = planEnv(wanted(), [], new Map())
      .map((s) => s.note)
      .join(" ");
    expect(notes).not.toContain(IOS);
    expect(notes).not.toContain(ANDROID);
    expect(prefix(IOS)).toBe("appl_…");
  });
});

// ── Vercel client, over a mocked fetch ──────────────────────────────────────

describe("Vercel client", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFetch(respond: (url: string, init: RequestInit) => unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(respond(url, init)), { status: 200 });
      })
    );
    return calls;
  }

  const creds = { token: "vtok", projectId: "prj_1", teamId: "team_1" };

  it("lists names, types and targets, scoped to the team", async () => {
    const calls = stubFetch(() => ({
      envs: [
        { id: "e1", key: "A", type: "sensitive", target: ["production"], value: "" },
        { id: "e2", key: "B", type: "encrypted", target: "preview" },
      ],
    }));
    const vars = await listEnv(vercelClient(creds), "prj_1");
    expect(vars).toEqual([
      { id: "e1", key: "A", type: "sensitive", target: ["production"] },
      { id: "e2", key: "B", type: "encrypted", target: ["preview"] },
    ]);
    expect(calls[0]?.url).toBe("https://api.vercel.com/v10/projects/prj_1/env?teamId=team_1");
  });

  it("creates in production only and updates by id", async () => {
    const calls = stubFetch(() => ({}));
    const get = vercelClient(creds);
    await createEnv(get, "prj_1", "K", "v", "sensitive");
    await updateEnv(get, "prj_1", "e9", "v2");
    expect(calls.map((c) => [c.init.method, new URL(c.url).pathname])).toEqual([
      ["POST", "/v10/projects/prj_1/env"],
      ["PATCH", "/v9/projects/prj_1/env/e9"],
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      key: "K",
      value: "v",
      type: "sensitive",
      target: ["production"],
    });
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ value: "v2" });
  });

  it("refuses to read back anything but a non-sensitive public value", async () => {
    stubFetch(() => ({ value: "x" }));
    const get = vercelClient(creds);
    await expect(
      readPublicValue(get, "prj_1", envVar("REVENUECAT_SECRET_KEY", { type: "encrypted" }))
    ).rejects.toThrow("Refusing");
    await expect(
      readPublicValue(get, "prj_1", envVar(SECRET_VARS.iosKey, { type: "sensitive" }))
    ).rejects.toThrow("Refusing");
    await expect(readPublicValue(get, "prj_1", envVar(SECRET_VARS.iosKey))).resolves.toBe("x");
  });
});

describe("waitUntilLive", () => {
  const WRITTEN_AT = 1_000;

  /** Ours moves through `states`; production serves `serving`; other deployments are as given. */
  function sequence(
    states: string[],
    serving: string,
    others: Record<string, { readyState: string; createdAt: number }> = {
      dpl_old: { readyState: "READY", createdAt: WRITTEN_AT - 1 },
    }
  ): VercelClient {
    let i = 0;
    return async (path: string) => {
      if (path === "/v13/deployments/dpl_new") {
        const readyState = states[Math.min(i, states.length - 1)];
        i++;
        return { id: "dpl_new", readyState, createdAt: WRITTEN_AT + 1 };
      }
      const other = /^\/v13\/deployments\/(.+)$/.exec(path)?.[1];
      if (other) return { id: other, ...others[other] };
      return { name: "app", targets: { production: { id: serving } } };
    };
  }

  it("is live once the deployment is READY and serving production", async () => {
    const result = await waitUntilLive(
      sequence(["BUILDING", "READY"], "dpl_new"),
      "prj",
      "dpl_new",
      { writtenAt: WRITTEN_AT, pollMs: 0 }
    );
    expect(result).toEqual({ live: true, servingId: "dpl_new" });
  });

  it("isn't live while READY but production still serves the old deployment", async () => {
    const result = await waitUntilLive(sequence(["READY"], "dpl_old"), "prj", "dpl_new", {
      writtenAt: WRITTEN_AT,
      pollMs: 1,
      timeoutMs: 20,
    });
    expect(result.live).toBe(false);
  });

  it("counts a newer production deployment built after the writes as live", async () => {
    const result = await waitUntilLive(
      sequence(["BUILDING"], "dpl_merge", {
        dpl_merge: { readyState: "READY", createdAt: WRITTEN_AT + 5 },
      }),
      "prj",
      "dpl_new",
      { writtenAt: WRITTEN_AT, pollMs: 0 }
    );
    expect(result).toEqual({ live: true, servingId: "dpl_merge" });
  });

  it("stops on a failed build", async () => {
    const result = await waitUntilLive(
      sequence(["BUILDING", "ERROR"], "dpl_old"),
      "prj",
      "dpl_new",
      { writtenAt: WRITTEN_AT, pollMs: 0 }
    );
    expect(result).toEqual({ live: false, reason: "the deployment ended ERROR" });
  });
});

describe("productionRedeployBlocker", () => {
  const list =
    (deployments: { uid: string; state: string; createdAt: number }[]): VercelClient =>
    async () => ({ deployments });

  it("allows a redeploy when the newest built deployment is serving and nothing is building", async () => {
    const get = list([
      { uid: "dpl_b", state: "READY", createdAt: 2 },
      { uid: "dpl_a", state: "READY", createdAt: 1 },
    ]);
    expect(await productionRedeployBlocker(get, "prj", "dpl_b")).toBeNull();
  });

  it("refuses while a production deployment is building", async () => {
    const get = list([
      { uid: "dpl_c", state: "BUILDING", createdAt: 3 },
      { uid: "dpl_b", state: "READY", createdAt: 2 },
    ]);
    expect(await productionRedeployBlocker(get, "prj", "dpl_b")).toContain("building (dpl_c)");
  });

  it("refuses when production serves an older deployment (rolled back)", async () => {
    const get = list([
      { uid: "dpl_b", state: "READY", createdAt: 2 },
      { uid: "dpl_a", state: "READY", createdAt: 1 },
    ]);
    expect(await productionRedeployBlocker(get, "prj", "dpl_a")).toContain("rolled back");
  });
});

describe("probeLiveWebhook", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStatuses(statuses: number[]) {
    let i = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response("{}", { status: statuses[Math.min(i++, statuses.length - 1)] })
      )
    );
  }

  it("retries a 403 from an edge still on the old deployment, then accepts a 400", async () => {
    stubStatuses([403, 400]);
    expect(await probeLiveWebhook("s", { attempts: 3, pauseMs: 0 })).toBe(400);
  });

  it("reports a 403 that persists as a refusal", async () => {
    stubStatuses([403]);
    expect(await probeLiveWebhook("s", { attempts: 2, pauseMs: 0 })).toBe(403);
  });
});

describe("recoveryAdvice", () => {
  it("says production refuses deliveries now only once a new deployment is live", () => {
    expect(recoveryAdvice("before-writes")).toContain("Nothing was written");
    expect(recoveryAdvice("written")).toContain("next production deployment");
    expect(recoveryAdvice("live")).toContain("now refuses");
  });
});

describe("vercelCredentials", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses a token in the environment", () => {
    vi.stubEnv("VERCEL_TOKEN", "vtok");
    vi.stubEnv("VERCEL_PROJECT_ID", "prj_1");
    expect(() => vercelCredentials()).toThrow("VERCEL_TOKEN_PATH");
  });

  it("names what's missing without reading anything", () => {
    vi.stubEnv("VERCEL_TOKEN", "");
    vi.stubEnv("VERCEL_TOKEN_PATH", "");
    vi.stubEnv("VERCEL_PROJECT_ID", "");
    expect(() => vercelCredentials()).toThrow(MissingCredentials);
  });
});

describe("rc.webhook.update", () => {
  it("sends url and the every-event scope, never the Authorization header", async () => {
    const calls: { path: string; json: unknown }[] = [];
    const get: RevenueCatClient = async (path, opts = {}) => {
      calls.push({ path, json: opts.json });
      return {};
    };
    const ids = rcIdsFrom({
      apps: [],
      products: [],
      entitlements: [],
      offerings: [],
      webhooks: [],
    });
    await applyRevenueCatAction(get, ids, {
      kind: "rc.webhook.update",
      webhookId: "wh1",
      url: "https://story-bloom.shredstack.net/api/revenuecat/webhook",
    });
    expect(calls).toEqual([
      {
        path: "/integrations/webhooks/wh1",
        json: {
          url: "https://story-bloom.shredstack.net/api/revenuecat/webhook",
          environment: null,
          event_types: null,
          app_id: null,
        },
      },
    ]);
  });
});

describe("isProductionKey", () => {
  it("takes the type's production key and never a sandbox one", () => {
    expect(isProductionKey("rcb_live0123456789", "rcb_")).toBe(true);
    expect(isProductionKey("rcb_sb_0123456789", "rcb_")).toBe(false);
    expect(isProductionKey("appl_0123456789", "rcb_")).toBe(false);
    expect(isProductionKey(IOS, "appl_")).toBe(true);
  });
});
