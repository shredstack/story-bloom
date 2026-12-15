/**
 * App Store Connect build lookups and the TestFlight steps after an upload:
 * wait for processing, set "What to Test", optionally add a beta group.
 * Uploading is `xcodebuild -exportArchive`'s job, never this module's.
 */
import { z } from "zod";
import type { AppleClient } from "../store-sync/apple";

const appsSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ bundleId: z.string() }).passthrough() })
  ),
});

const buildSchema = z.object({
  id: z.string(),
  attributes: z
    .object({ version: z.string(), processingState: z.string().optional() })
    .passthrough(),
});
const buildsSchema = z.object({ data: z.array(buildSchema) }).passthrough();
export type AscBuild = z.infer<typeof buildSchema>;

const localizationsSchema = z.object({
  data: z.array(
    z.object({ id: z.string(), attributes: z.object({ locale: z.string() }).passthrough() })
  ),
});

const groupsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z
        .object({ name: z.string(), isInternalGroup: z.boolean().optional() })
        .passthrough(),
    })
  ),
});

export async function appIdFor(asc: AppleClient, bundleId: string): Promise<string> {
  const apps = appsSchema.parse(
    await asc(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&fields[apps]=bundleId`)
  );
  const app = apps.data.find((a) => a.attributes.bundleId === bundleId);
  if (!app) throw new Error(`No App Store Connect app has bundle id ${bundleId}`);
  return app.id;
}

/** Every build of one marketing version (`preReleaseVersion`). Apple caps a page at 200. */
export async function buildsOfVersion(
  asc: AppleClient,
  appId: string,
  marketing: string
): Promise<AscBuild[]> {
  const query = [
    `filter[app]=${appId}`,
    `filter[preReleaseVersion.version]=${encodeURIComponent(marketing)}`,
    "fields[builds]=version,processingState",
    "limit=200",
  ].join("&");
  return buildsSchema.parse(await asc(`/v1/builds?${query}`)).data;
}

/** Whether App Store Connect already has this build number, or a higher one, for the version. */
export function hasBuildOrHigher(builds: readonly AscBuild[], build: number): boolean {
  return builds.some((b) => Number(b.attributes.version) >= build);
}

// ── Processing ──────────────────────────────────────────────────────────────

export interface PollOptions {
  timeoutMs: number;
  intervalMs: number;
  /** Injected so the tests don't wait. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onWait?: (state: string) => void;
}

/**
 * Wait until the uploaded build is `VALID`. A build that hasn't appeared yet is
 * still processing (Apple lists it a few minutes after the upload finishes).
 * `FAILED` / `INVALID` and the timeout throw.
 */
export async function waitForProcessedBuild(
  asc: AppleClient,
  appId: string,
  marketing: string,
  build: number,
  opts: PollOptions
): Promise<AscBuild> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const found = (await buildsOfVersion(asc, appId, marketing)).find(
      (b) => Number(b.attributes.version) === build
    );
    const state = found?.attributes.processingState ?? "NOT_LISTED_YET";
    if (found && state === "VALID") return found;
    if (state === "FAILED" || state === "INVALID") {
      throw new Error(
        `App Store Connect marked ${marketing} (${build}) ${state}. Apple's email to the account holder says why.`
      );
    }
    if (now() + opts.intervalMs > deadline) {
      throw new Error(
        `${marketing} (${build}) was still ${state} after ${Math.round(opts.timeoutMs / 60_000)} minutes`
      );
    }
    opts.onWait?.(state);
    await sleep(opts.intervalMs);
  }
}

/**
 * Whether App Store Connect lists this exact build, in any processing state,
 * looking until the timeout. After an upload whose reply was lost (the export
 * timed out), this says whether the build got through: Apple refuses a second
 * upload of the same build number, so retrying a build that landed only fails.
 * Apple lists a build a few minutes after its upload finishes.
 */
export async function waitForListedBuild(
  asc: AppleClient,
  appId: string,
  marketing: string,
  build: number,
  opts: PollOptions
): Promise<boolean> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const builds = await buildsOfVersion(asc, appId, marketing);
    if (builds.some((b) => Number(b.attributes.version) === build)) return true;
    if (now() + opts.intervalMs > deadline) return false;
    opts.onWait?.("NOT_LISTED_YET");
    await sleep(opts.intervalMs);
  }
}

// ── TestFlight ──────────────────────────────────────────────────────────────

/** Create or update the build's en-US "What to Test". */
export async function upsertWhatToTest(
  asc: AppleClient,
  buildId: string,
  whatsNew: string
): Promise<"created" | "updated"> {
  const existing = localizationsSchema
    .parse(
      await asc(
        `/v1/builds/${buildId}/betaBuildLocalizations?fields[betaBuildLocalizations]=locale`
      )
    )
    .data.find((l) => l.attributes.locale === "en-US");
  if (existing) {
    await asc(`/v1/betaBuildLocalizations/${existing.id}`, {
      method: "PATCH",
      json: { data: { type: "betaBuildLocalizations", id: existing.id, attributes: { whatsNew } } },
    });
    return "updated";
  }
  await asc(`/v1/betaBuildLocalizations`, {
    method: "POST",
    json: {
      data: {
        type: "betaBuildLocalizations",
        attributes: { locale: "en-US", whatsNew },
        relationships: { build: { data: { type: "builds", id: buildId } } },
      },
    },
  });
  return "created";
}

// ── App Store version ───────────────────────────────────────────────────────

const appStoreVersionsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z.object({ versionString: z.string(), appStoreState: z.string() }).passthrough(),
    })
  ),
});

const versionLocalizationsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      attributes: z
        .object({ locale: z.string(), whatsNew: z.string().nullable().optional() })
        .passthrough(),
    })
  ),
});

/** Still being prepared: its number, build and text can change. */
export const EDITABLE_APP_STORE_STATES: ReadonlySet<string> = new Set([
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
]);

/** Has been on the App Store, so a later version is an update with "What's New". */
export const RELEASED_APP_STORE_STATES: ReadonlySet<string> = new Set([
  "READY_FOR_SALE",
  "REPLACED_WITH_NEW_VERSION",
  "REMOVED_FROM_SALE",
  "DEVELOPER_REMOVED_FROM_SALE",
]);

export type AppStoreVersionResult =
  | {
      outcome: "prepared";
      version: string;
      /** The App Store version's id, for the App Review notes. */
      versionId: string;
      /** What happened to the version itself. */
      versionChange: "created" | `renumbered from ${string}` | "kept";
      /** Locales whose "What's New" was set; null on a first release, which has none. */
      whatsNewLocales: string[] | null;
    }
  | { outcome: "left alone"; reason: string };

type AppStoreVersion = z.infer<typeof appStoreVersionsSchema>["data"][number];

async function listAppStoreVersions(asc: AppleClient, appId: string): Promise<AppStoreVersion[]> {
  return appStoreVersionsSchema.parse(
    await asc(
      `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&fields[appStoreVersions]=versionString,appStoreState&limit=200`
    )
  ).data;
}

/**
 * The one iOS App Store version still being prepared (its text can change),
 * or null when every version is with Apple or released.
 */
export async function editableAppStoreVersion(
  asc: AppleClient,
  appId: string
): Promise<{ id: string; versionString: string; appStoreState: string } | null> {
  const editable = (await listAppStoreVersions(asc, appId)).find((v) =>
    EDITABLE_APP_STORE_STATES.has(v.attributes.appStoreState)
  );
  return editable ? { id: editable.id, ...editable.attributes } : null;
}

/**
 * Get the iOS App Store version ready for a person to submit: one editable
 * version numbered `marketing`, with `buildId` attached and, for an update,
 * "What's New" set to the release notes in every locale. Creates the version
 * when none is editable, and renumbers an editable one (a first version
 * rejected before release can be renumbered). Never submits. A version
 * already with Apple (waiting, in review, or approved and pending release) is
 * left alone, so CI can't swap the build under a review.
 */
export async function prepareAppStoreVersion(
  asc: AppleClient,
  appId: string,
  marketing: string,
  buildId: string,
  whatsNew: string
): Promise<AppStoreVersionResult> {
  const versions = await listAppStoreVersions(asc, appId);
  const released = versions.some((v) => RELEASED_APP_STORE_STATES.has(v.attributes.appStoreState));
  const editable = versions.find((v) => EDITABLE_APP_STORE_STATES.has(v.attributes.appStoreState));
  const withApple = versions.find(
    (v) =>
      !EDITABLE_APP_STORE_STATES.has(v.attributes.appStoreState) &&
      !RELEASED_APP_STORE_STATES.has(v.attributes.appStoreState)
  );
  if (!editable && withApple) {
    return {
      outcome: "left alone",
      reason: `${withApple.attributes.versionString} is ${withApple.attributes.appStoreState}`,
    };
  }

  let versionId: string;
  let versionChange: Extract<AppStoreVersionResult, { outcome: "prepared" }>["versionChange"];
  if (!editable) {
    const body = await asc(`/v1/appStoreVersions`, {
      method: "POST",
      json: {
        data: {
          type: "appStoreVersions",
          attributes: { platform: "IOS", versionString: marketing },
          relationships: { app: { data: { type: "apps", id: appId } } },
        },
      },
    });
    versionId = z.object({ data: z.object({ id: z.string() }) }).parse(body).data.id;
    versionChange = "created";
  } else {
    versionId = editable.id;
    const current = editable.attributes.versionString;
    if (current !== marketing) {
      await asc(`/v1/appStoreVersions/${versionId}`, {
        method: "PATCH",
        json: {
          data: {
            type: "appStoreVersions",
            id: versionId,
            attributes: { versionString: marketing },
          },
        },
      });
      versionChange = `renumbered from ${current}`;
    } else {
      versionChange = "kept";
    }
  }

  await asc(`/v1/appStoreVersions/${versionId}/relationships/build`, {
    method: "PATCH",
    json: { data: { type: "builds", id: buildId } },
  });

  if (!released) {
    return {
      outcome: "prepared",
      version: marketing,
      versionId,
      versionChange,
      whatsNewLocales: null,
    };
  }
  const localizations = versionLocalizationsSchema.parse(
    await asc(
      `/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?fields[appStoreVersionLocalizations]=locale,whatsNew&limit=50`
    )
  ).data;
  const stale = localizations.filter((l) => l.attributes.whatsNew !== whatsNew);
  for (const l of stale) {
    await asc(`/v1/appStoreVersionLocalizations/${l.id}`, {
      method: "PATCH",
      json: { data: { type: "appStoreVersionLocalizations", id: l.id, attributes: { whatsNew } } },
    });
  }
  return {
    outcome: "prepared",
    version: marketing,
    versionId,
    versionChange,
    whatsNewLocales: localizations.map((l) => l.attributes.locale),
  };
}

/**
 * Add the build to a beta group by name. Returns whether the group is
 * external: an external group's testers get a version's first build only after
 * Beta App Review, which the caller reports and doesn't wait for.
 */
export async function addBuildToGroup(
  asc: AppleClient,
  appId: string,
  buildId: string,
  groupName: string
): Promise<{ external: boolean }> {
  const groups = groupsSchema.parse(
    await asc(
      `/v1/betaGroups?filter[app]=${appId}&filter[name]=${encodeURIComponent(groupName)}&fields[betaGroups]=name,isInternalGroup`
    )
  );
  const group = groups.data.find((g) => g.attributes.name === groupName);
  if (!group) throw new Error(`No TestFlight group named "${groupName}"`);
  await asc(`/v1/betaGroups/${group.id}/relationships/builds`, {
    method: "POST",
    json: { data: [{ type: "builds", id: buildId }] },
  });
  return { external: group.attributes.isInternalGroup !== true };
}
